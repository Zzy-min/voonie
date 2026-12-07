"""Offline coverage for the Flash production candidate; no paid requests."""

import asyncio
import base64
import io
import json

import httpx
import pytest
from PIL import Image
from pydantic import ValidationError

from voonie.backend.app.core.config import Settings
from voonie.backend.app.models.schemas import CharacterConfig, ComicPanel
from voonie.backend.app.providers.image import ArkImageProvider, get_image_provider
from voonie.backend.app.services.image_gen_service import ImageGenService
from voonie.backend.app.services.storage_service import StorageService
from voonie.backend.tests.test_jobs import auth_headers, jobs_client, wait_for_job

FLASH = "doubao-seedream-5-0-flash-260915"
SEEDREAM4 = "doubao-seedream-4-0-250828"


def flash_settings(**overrides):
    return Settings(
        _env_file=None,
        **{
            "ARK_API_KEY": "offline-key",
            "ARK_IMAGE_MODEL": FLASH,
            "ARK_IDENTITY_ENABLED": True,
            "ARQ_INLINE": True,
            **overrides,
        },
    )


def picture():
    buffer = io.BytesIO()
    Image.new("RGB", (64, 48), "white").save(buffer, "PNG")
    return buffer.getvalue()


def test_flash_opt_in_uses_verified_parameters_and_identity_path():
    calls = []

    def handle(request):
        payload = json.loads(request.content)
        calls.append(payload)
        assert payload["model"] == FLASH
        assert payload["size"] == "2048x1536"
        assert payload["optimize_prompt_options"] == {"mode": "standard"}
        assert payload["watermark"] is False
        assert "stream" not in payload and "sequential_image_generation" not in payload
        assert "seed" not in payload
        return httpx.Response(
            200, json={"data": [{"b64_json": base64.b64encode(picture()).decode()}]}
        )

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            provider = ArkImageProvider(flash_settings(), client)
            assert getattr(provider, "scene_prompt_required", False)
            assert (
                await provider.generate("anonymous scene", ref_image=picture(), seed=1)
                == picture()
            )

    asyncio.run(run())
    assert len(calls) == 1


def test_explicit_ark_requires_credentials_and_never_selects_another_provider():
    with pytest.raises(ValidationError, match="Ark image generation requires"):
        Settings(
            _env_file=None,
            IMAGE_PROVIDER="ark",
            ARK_API_KEY="",
            OPENAI_API_KEY="offline",
        )
    assert isinstance(
        get_image_provider(flash_settings(IMAGE_PROVIDER="ark")), ArkImageProvider
    )


def test_flash_process_local_identity_requires_inline_jobs():
    with pytest.raises(ValidationError, match="inline job execution"):
        flash_settings(ARQ_INLINE=False)


def test_ark_disabled_identity_does_not_inherit_dashscope_enabled_flag():
    async def run():
        settings = flash_settings(
            ARK_IDENTITY_ENABLED=False, DASHSCOPE_IDENTITY_ENABLED=True
        )
        provider = ArkImageProvider(settings)
        assert not getattr(provider, "scene_prompt_required", False)
        with pytest.raises(RuntimeError, match="人物参考尚未启用"):
            await ImageGenService(
                provider=provider, app_settings=settings
            ).identity_portrait(
                "owner",
                CharacterConfig(),
                None,
                1,
                "watercolor",
            )

    asyncio.run(run())


def test_cached_portrait_tracks_actual_ark_model_and_retains_explicit_reference():
    calls = []

    def handle(request):
        payload = json.loads(request.content)
        calls.append(payload)
        assert "image" not in payload
        return httpx.Response(
            200, json={"data": [{"b64_json": base64.b64encode(picture()).decode()}]}
        )

    async def run():
        settings = flash_settings()
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            service = ImageGenService(
                provider=ArkImageProvider(settings, client), app_settings=settings
            )
            character = CharacterConfig()
            for _ in range(2):
                await service.independent_identity(
                    "owner", character, None, "watercolor", {}
                )
            assert len(calls) == 1
            settings.ARK_IMAGE_MODEL = SEEDREAM4
            await service.independent_identity(
                "owner", character, None, "watercolor", {}
            )
            assert [item["model"] for item in calls] == [FLASH, SEEDREAM4]
            explicit = base64.b64encode(picture()).decode()
            assert (
                await service.independent_identity(
                    "owner",
                    character,
                    None,
                    "watercolor",
                    {"ref_image_b64": explicit},
                )
                == picture()
            )
            assert len(calls) == 2
            service.identity_cache.clear_owner("owner")

    asyncio.run(run())


@pytest.mark.parametrize("model", [FLASH, SEEDREAM4])
def test_seedream_jobs_and_both_redraw_entries_share_portrait(
    jobs_client, monkeypatch, model
):
    calls = []

    def handle(request):
        payload = json.loads(request.content)
        calls.append(payload)
        return httpx.Response(
            200, json={"data": [{"b64_json": base64.b64encode(picture()).decode()}]}
        )

    async def forbidden_old_scene(*args, **kwargs):
        raise AssertionError("Flash must not use an old diary scene as identity")

    monkeypatch.setattr(
        "voonie.backend.app.workers.comic_job.retained_identity_reference",
        forbidden_old_scene,
    )
    app = jobs_client.app
    settings = flash_settings(ARK_IMAGE_MODEL=model)
    # MockTransport has no real connection pool; jobs may use separate loops.
    client = httpx.AsyncClient(transport=httpx.MockTransport(handle))
    app.state.image_service = ImageGenService(
        provider=ArkImageProvider(settings, client),
        app_settings=settings,
        storage=app.state.storage,
    )
    try:
        headers = auth_headers(jobs_client, "flash-identity-owner")
        for _ in range(2):
            created = jobs_client.post(
                "/api/v1/jobs/comic",
                headers=headers,
                json={"text": "今天傍晚下班后走到小吃摊，买了一碗热面，心情放松。"},
            )
            assert created.status_code == 202
            done = wait_for_job(jobs_client, created.json()["job_id"], headers)
            assert done["status"] == "done", done
        retried = jobs_client.post(
            f"/api/v1/artifacts/{done['result']['artifact_id']}/panels/1/retry",
            headers=headers,
        )
        assert retried.status_code == 202
        assert (
            wait_for_job(jobs_client, retried.json()["job_id"], headers)["status"]
            == "done"
        )
        redrawn = jobs_client.post(
            f"/api/v1/diaries/{done['job_id']}/panels/1/regenerate",
            headers=headers,
            json={},
        )
        assert redrawn.status_code == 200, redrawn.text
        portraits = [p for p in calls if p["prompt"].startswith("请绘制独立人物设定图")]
        scenes = [p for p in calls if p not in portraits]
        assert len(portraits) == 1 and "image" not in portraits[0]
        assert len(scenes) >= 4
        assert all(
            "身体动作、视线方向和表情必须由本张动作决定" in p["prompt"] for p in scenes
        )
        assert all(len(p["image"]) == 1 for p in scenes)
        assert len({p["image"][0] for p in scenes}) == 1
        assert all(p["model"] == model for p in calls)
    finally:
        for owner in {key[0] for key in app.state.image_service.identity_cache.entries}:
            app.state.image_service.identity_cache.clear_owner(owner)
        asyncio.run(client.aclose())


def test_flash_and_4_send_identical_scene_prompts_and_reference_bytes(tmp_path):
    calls = []

    def handle(request):
        calls.append(json.loads(request.content))
        return httpx.Response(
            200, json={"data": [{"b64_json": base64.b64encode(picture()).decode()}]}
        )

    async def run():
        panel = ComicPanel(
            panel_id=1,
            scene_desc="厨房灶台有一锅面和一个煎蛋",
            character_action="右手拿筷子搅面，低头看锅，嘴角轻轻上扬",
        )
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            for model in [FLASH, SEEDREAM4]:
                settings = flash_settings(
                    ARK_IMAGE_MODEL=model, TEMP_MEDIA_DIR=tmp_path
                )
                service = ImageGenService(
                    provider=ArkImageProvider(settings, client),
                    app_settings=settings,
                    storage=StorageService(settings),
                )
                await service.generate_panel_image(
                    panel,
                    CharacterConfig(),
                    "温柔水彩，横幅4:3",
                    ref_image=picture(),
                    seed=1,
                )

    asyncio.run(run())
    assert len(calls) == 2
    assert calls[0]["prompt"] == calls[1]["prompt"]
    assert calls[0]["image"] == calls[1]["image"]
    assert calls[0]["size"] == calls[1]["size"] == "2048x1536"
    assert (
        calls[0]["optimize_prompt_options"]
        == calls[1]["optimize_prompt_options"]
        == {"mode": "standard"}
    )
    assert "低头看锅" in calls[0]["prompt"]
