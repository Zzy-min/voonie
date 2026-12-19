import asyncio
from voonie.backend.app.services.burst import Compute
import json
import logging
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
from arq import create_pool
from arq.connections import RedisSettings
from fastapi import Depends, FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from redis.exceptions import RedisError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from voonie.backend.app.db.engine import database_engine

from voonie.backend.app.api.routers import auth, entries, health, jobs, metrics as metrics_router
from voonie.backend.app.api.deps import TEST_USER_ID, get_current_user
from voonie.backend.app.core.config import Settings, settings
from voonie.backend.app.core.exceptions import ApiError, register_exception_handlers
from voonie.backend.app.routers import diary_router, pet_router
from voonie.backend.app.services.metrics import StatusWindow
from voonie.backend.app.services.comic_composer import ComicComposer
from voonie.backend.app.services.image_gen_service import ImageGenService
from voonie.backend.app.services.storage_service import StorageService
from voonie.backend.app.services.storyboard_agent import StoryboardAgent
from voonie.backend.app.services.asr_service import ASRService
from voonie.backend.app.providers.embeddings import get_embedding_provider
from voonie.backend.app.services.memory_service import MemoryService
from voonie.backend.app.services.rate_limiter import RateLimiter
from voonie.backend.app.services.pet_agent import PetCompanionAgent
from voonie.backend.app.services.job_recovery import recover_interrupted_jobs
from voonie.backend.app.services.content_review import ContentReview
from voonie.backend.app.db.models import Base, Character, CharacterReference, DiaryArtifact, DiaryReference, Panel, User
from voonie.backend.app.db.session import get_db

WEB_DIR = Path(__file__).resolve().parents[2] / "web"
LEGACY_WEB_DIR = WEB_DIR


def build_lifespan(app_settings: Settings):
    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        app_settings.TEMP_MEDIA_DIR.mkdir(parents=True, exist_ok=True)
        if app_settings.TESTING:
            async with app.state.db_engine.begin() as connection:
                await connection.run_sync(Base.metadata.create_all)
            async with app.state.db_session_factory() as session:
                if await session.get(User, TEST_USER_ID) is None:
                    session.add(User(id=TEST_USER_ID, device_id="test-device"))
                    await session.commit()
        if app_settings.ARQ_INLINE:
            recovered_jobs = await recover_interrupted_jobs(app.state.db_session_factory)
            if recovered_jobs:
                logging.getLogger("voonie.jobs").warning(
                    "Recovered %s interrupted inline jobs after process restart",
                    recovered_jobs,
                )
        http_client = httpx.AsyncClient(limits=httpx.Limits(max_connections=100, max_keepalive_connections=20))
        app.state.http_client = http_client
        app.state.wechat_subscribe_client = http_client
        from voonie.backend.app.services import voice_queue
        app.state.voice_pending = set()
        hardware_recovery = None
        if app_settings.HARDWARE_ENABLED:
            from voonie.backend.app.services.hardware import recovery_loop
            hardware_recovery = asyncio.create_task(recovery_loop(app))
        app.state.content_review = ContentReview(app_settings, http_client)
        import os
        worker_server = None
        if os.getenv("VOLING_WORKER_SOCKET") and os.getenv("VOLING_WORKER_PERCENT","0") != "0":
            from voonie.backend.app.services.panel_channel import Channel
            channel = Channel(os.environ["VOLING_WORKER_TOKEN"],int(os.environ["VOLING_WORKER_PERCENT"]))
            worker_server = await channel.serve(os.environ["VOLING_WORKER_SOCKET"])
            app.state.image_service.channel = channel
        await voice_queue.recover(app)
        if app_settings.ARQ_INLINE:
            from voonie.backend.app.services.leases import resume
            await resume(app)
        if not app_settings.ARQ_INLINE:
            try:
                redis_settings = RedisSettings.from_dsn(app_settings.REDIS_URL)
                redis_settings.conn_retries = 1
                redis_settings.conn_retry_delay = 0
                app.state.arq_pool = await create_pool(redis_settings)
                app.state.redis = app.state.arq_pool
            except (OSError, RedisError):
                app.state.arq_pool = None
                app.state.redis = None
        try:
            yield
        finally:
            if hardware_recovery:
                hardware_recovery.cancel()
                await asyncio.gather(hardware_recovery, return_exceptions=True)
            if app.state.inline_tasks:
                await asyncio.gather(*app.state.inline_tasks, return_exceptions=True)
            if worker_server:
                worker_server.close()
                await worker_server.wait_closed()
            if app.state.arq_pool is not None:
                await app.state.arq_pool.aclose()
            await http_client.aclose()
            await app.state.db_engine.dispose()

    return lifespan


def create_app(app_settings: Settings | None = None) -> FastAPI:
    app_settings = app_settings or settings
    app = FastAPI(
        title=app_settings.APP_NAME,
        version=app_settings.VERSION,
        description="Voonie voice comic diary and companion API",
        lifespan=build_lifespan(app_settings),
    )
    app.state.settings = app_settings
    app.state.db_engine = database_engine(app_settings.DATABASE_URL)
    app.state.db_session_factory = async_sessionmaker(app.state.db_engine, expire_on_commit=False)
    app.state.redis = None
    app.state.arq_pool = None
    app.state.inline_tasks = set()
    app.state.hardware_semaphore = asyncio.Semaphore(2)
    app.state.hardware_inflight = set()
    from voonie.backend.app.services.hardware_body_limit import HardwareBodyLimit
    app.add_middleware(HardwareBodyLimit, path=f"{app_settings.API_PREFIX}/hardware/recordings",
                       max_bytes=min(app_settings.MAX_AUDIO_BYTES, 4_000_000) + 16384)
    app.state.compute = Compute(app_settings)
    app.state.status_window = StatusWindow()
    app.state.inline_job_semaphore = app.state.compute.comic
    app.state.storage = StorageService(app_settings)
    app.state.storyboard_agent = StoryboardAgent(app_settings=app_settings)
    app.state.image_service = ImageGenService(app_settings=app_settings, storage=app.state.storage)
    app.state.composer = ComicComposer(storage=app.state.storage)
    app.state.asr_service = ASRService(app_settings=app_settings)
    app.state.embedding_provider = get_embedding_provider(app_settings)
    app.state.memory_service = MemoryService(app.state.embedding_provider)
    app.state.rate_limiter = RateLimiter()
    app.state.pet_agent = PetCompanionAgent(app_settings=app_settings)
    from voonie.backend.app.services.diary_analyzer import DiaryAnalyzer
    app.state.diary_analyzer = DiaryAnalyzer(app_settings=app_settings)
    from voonie.backend.app.providers.llm import get_llm_provider
    from voonie.backend.app.services.transcript_polisher import TranscriptPolisher
    app.state.transcript_polisher = TranscriptPolisher(
        provider=get_llm_provider(app_settings)
        if app_settings.DEEPSEEK_API_KEY or app_settings.OPENAI_API_KEY else None,
    )

    wildcard_cors = "*" in app_settings.CORS_ORIGINS
    app.add_middleware(
        CORSMiddleware,
        allow_origins=app_settings.CORS_ORIGINS,
        allow_credentials=not wildcard_cors,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=[
            "Authorization", "Content-Type", "Prefer", "Idempotency-Key",
            "X-Request-ID", "X-Trace-ID",
        ],
        expose_headers=["X-Request-ID", "X-Trace-ID"],
    )

    register_exception_handlers(app)

    access_logger = logging.getLogger("voonie.access")

    @app.middleware("http")
    async def structured_access_log(request: Request, call_next):
        request_id = (request.headers.get("X-Request-ID") or uuid.uuid4().hex)[:128]
        trace_id = (request.headers.get("X-Trace-ID") or request_id)[:128]
        request.state.request_id = request_id
        request.state.trace_id = trace_id
        started = time.perf_counter()
        response = None
        status_code = 500
        try:
            response = await call_next(request)
            status_code = response.status_code
            return response
        finally:
            if response is not None:
                response.headers["X-Request-ID"] = request_id
                response.headers["X-Trace-ID"] = trace_id
            request.app.state.status_window.record(
                status_code, busy=getattr(request.state, "backpressure", False)
            )
            access_logger.info(json.dumps({
                "event": "http_request",
                "request_id": request_id,
                "trace_id": trace_id,
                "user_id": getattr(request.state, "user_id", None),
                "job_id": getattr(request.state, "job_id", None),
                "stage": "request_complete",
                "method": request.method,
                "path": request.url.path,
                "status": status_code,
                "provider_latency_ms": None,
                "tokens": None,
                "cost_usd": None,
                "duration_ms": round((time.perf_counter() - started) * 1000, 2),
            }, separators=(",", ":")))
    app.include_router(health.router)
    app.include_router(metrics_router.router)
    app.include_router(auth.router, prefix=app_settings.API_PREFIX)
    app.include_router(jobs.router, prefix=app_settings.API_PREFIX)
    app.include_router(entries.router, prefix=app_settings.API_PREFIX)
    from voonie.backend.app.api.routers import artifacts, characters, daily
    app.include_router(characters.router, prefix=app_settings.API_PREFIX)
    app.include_router(artifacts.router, prefix=app_settings.API_PREFIX)
    app.include_router(daily.router, prefix=app_settings.API_PREFIX)
    from voonie.backend.app.api.routers import feedback, me
    app.include_router(me.router, prefix=app_settings.API_PREFIX)
    app.include_router(feedback.router, prefix=app_settings.API_PREFIX)
    from voonie.backend.app.api.routers import shares
    app.include_router(shares.router, prefix=app_settings.API_PREFIX)
    from voonie.backend.app.api.routers import hardware
    app.include_router(hardware.router, prefix=app_settings.API_PREFIX)
    app.include_router(diary_router.router, prefix=app_settings.API_PREFIX)
    app.include_router(pet_router.router, prefix=app_settings.API_PREFIX)

    app_settings.TEMP_MEDIA_DIR.mkdir(parents=True, exist_ok=True)

    @app.get("/media/{filename}", name="media")
    async def serve_private_media(
        filename: str,
        thumbnail: bool = False,
        current_user: User = Depends(get_current_user),
        db: AsyncSession = Depends(get_db),
    ):
        if Path(filename).name != filename:
            raise ApiError(404, "media_not_found", "Media not found")
        if filename in {"", ".", ".."} or "\\" in filename:
            raise ApiError(404, "media_not_found", "Media not found")
        from voonie.backend.app.services.media_access import owns_media
        if not await owns_media(db, current_user.id, filename, app_settings.TEMP_MEDIA_DIR):
            raise ApiError(404, "media_not_found", "Media not found")
        media_path = app_settings.TEMP_MEDIA_DIR / filename
        if media_path.is_symlink() or not media_path.is_file():
            raise ApiError(404, "media_not_found", "Media not found")
        if thumbnail:
            # Ownership is checked above for every request, including thumbnails.
            try:
                data = await app.state.compute.thumbnail(app.state.storage, media_path, current_user.id)
            except (OSError, ValueError):
                raise ApiError(422, "invalid_image", "This media has no image thumbnail")
            return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=300"})
        return FileResponse(str(media_path))

    assets_dir = LEGACY_WEB_DIR / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)
    app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")
    app.mount("/static", StaticFiles(directory=str(LEGACY_WEB_DIR)), name="static")

    @app.get("/")
    async def serve_index():
        return {
            "status": "ok",
            "app": app_settings.APP_NAME,
            "ui": "v2",
            "ui_dev": "http://127.0.0.1:5173/",
            "legacy_ui": "/legacy/",
        }

    @app.get("/legacy/")
    async def serve_legacy_index():
        index_file = LEGACY_WEB_DIR / "index.html"
        if index_file.exists():
            return FileResponse(str(index_file))
        return {"status": "missing", "app": app_settings.APP_NAME}

    @app.get("/style.css")
    async def serve_css():
        return FileResponse(str(LEGACY_WEB_DIR / "style.css"))

    @app.get("/app.js")
    async def serve_js():
        return FileResponse(str(LEGACY_WEB_DIR / "app.js"))

    return app


app = create_app()

if __name__ == "__main__":
    import uvicorn

    uvicorn.run("voonie.backend.app.main:app", host="0.0.0.0", port=8000, reload=True)
