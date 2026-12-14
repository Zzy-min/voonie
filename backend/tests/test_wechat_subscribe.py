import asyncio
from datetime import datetime, timezone
import json
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from voonie.backend.app.core.config import Settings
from voonie.backend.app.core.security import create_token
from voonie.backend.app.db.models import Job, User
from voonie.backend.app.main import create_app
from voonie.backend.app.models.schemas import ComicPanel, EmotionSummary, Storyboard
from voonie.backend.app.services.wechat_subscribe import (
    clear_token_cache,
    deliver_job_notification,
    send_diary_ready_notification,
)
from voonie.backend.app.workers.comic_job import execute_comic_job


def _make_mock_wechat_client(sent_calls: list[dict], *, fail_first_send_40001: bool = False, outage: bool = False) -> httpx.AsyncClient:
    token_calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal token_calls
        if request.url.path.endswith("/cgi-bin/stable_token"):
            token_calls += 1
            body = json.loads(request.content.decode("utf-8"))
            token = "tok-2" if body.get("force_refresh") else f"tok-{token_calls}"
            return httpx.Response(200, json={"access_token": token, "expires_in": 7200})

        if request.url.path.endswith("/cgi-bin/message/subscribe/send"):
            access_token = request.url.params.get("access_token")
            payload = json.loads(request.content.decode("utf-8"))
            sent_calls.append({"access_token": access_token, "body": payload})
            if outage and len(sent_calls) == 1:
                raise httpx.ConnectError("offline")
            if fail_first_send_40001 and access_token == "tok-1":
                return httpx.Response(200, json={"errcode": 40001, "errmsg": "invalid credential"})
            return httpx.Response(200, json={"errcode": 0, "errmsg": "ok"})

        return httpx.Response(404, json={"errcode": 404})

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def test_send_diary_ready_notification_formats_fields_and_retries_40001():
    clear_token_cache()
    sent_calls: list[dict] = []
    settings = Settings(TESTING=True, WECHAT_APP_ID="wx_app_1", WECHAT_APP_SECRET="wx_sec_1")

    async def run():
        async with _make_mock_wechat_client(sent_calls, fail_first_send_40001=True) as client:
            return await send_diary_ready_notification(
                settings,
                openid="openid-user-1",
                job_id="job-123",
                title="这是一个超级长超级长的绘本日记标题测试",
                finished_at=datetime(2026, 12, 13, 15, 30, tzinfo=timezone.utc),
                miniprogram_state="developer",
                client=client,
            )

    ok, reason = asyncio.run(run())
    assert ok is True
    assert reason is None
    assert len(sent_calls) == 2
    final_body = sent_calls[-1]["body"]
    assert sent_calls[-1]["access_token"] == "tok-2"
    assert final_body["touser"] == "openid-user-1"
    assert final_body["template_id"] == settings.WECHAT_DIARY_READY_TEMPLATE_ID
    assert final_body["page"] == "pages/diary/index?id=job-123"
    assert final_body["miniprogram_state"] == "developer"
    assert final_body["data"]["thing2"]["value"] == "绘本日记"
    assert len(final_body["data"]["thing1"]["value"]) <= 20
    assert final_body["data"]["thing1"]["value"].startswith("《这是一个")
    assert final_body["data"]["time3"]["value"] == "2026年12月13日 23:30"


def test_subscribe_running_job_and_deliver_on_completion(tmp_path):
    clear_token_cache()
    sent_calls: list[dict] = []
    settings = Settings(
        TESTING=True,
        ARQ_INLINE=True,
        WECHAT_APP_ID="wx_app_2",
        WECHAT_APP_SECRET="wx_sec_2",
        DATABASE_URL=f"sqlite+aiosqlite:///{(tmp_path / 'sub_worker.db').as_posix()}",
        TEMP_MEDIA_DIR=tmp_path / "media",
    )
    app = create_app(settings)

    with TestClient(app) as client:
        mock_wx = _make_mock_wechat_client(sent_calls)
        app.state.wechat_subscribe_client = mock_wx

        async def seed():
            async with app.state.db_session_factory() as session:
                user = User(wechat_openid="openid-bound-1", nickname="WeChatUser")
                session.add(user)
                await session.flush()
                job = Job(
                    user_id=user.id,
                    type="comic",
                    status="queued",
                    stage="queued",
                    request_json={
                        "text": "今天傍晚和朋友去江边吹风，心情变得特别轻松。",
                        "local_id": "sub-run-1",
                        "timezone": "Asia/Shanghai",
                    },
                )
                session.add(job)
                await session.commit()
                return user.id, job.id

        user_id, job_id = asyncio.run(seed())
        token, _ = create_token(user_id, "access", settings)
        headers = {"Authorization": f"Bearer {token}"}

        resp = client.post(
            f"/api/v1/jobs/{job_id}/subscribe",
            headers=headers,
            json={"miniprogram_state": "trial"},
        )
        assert resp.status_code == 200
        assert resp.json() == {
            "job_id": job_id,
            "subscribed": True,
            "delivered": False,
            "reason": None,
        }
        assert len(sent_calls) == 0

        storyboard = Storyboard(
            title="江边晚风",
            organized_diary="今天傍晚和朋友去江边吹风，心情变得特别轻松。",
            emotion=EmotionSummary(
                primary_emotion="calm",
                emotion_label_zh="轻松",
                mood_score=8,
                analysis="和朋友散步让心情变得轻松。",
            ),
            emotion_curve=[],
            key_quote="晚风很温柔。",
            companion_note="今天也很棒，继续保持好心情。",
            panels=[
                ComicPanel(
                    panel_id=1,
                    shot_type="medium_shot",
                    scene_desc="傍晚江边散步",
                    character_action="微笑着看江面",
                    narration="晚风吹过真舒服",
                )
            ],
        )

        class FakeStoryboardAgent:
            async def generate_storyboard(self, text, character, style, user_nickname="小主人"):
                return storyboard

        class FakeImageService:
            def __init__(self):
                self.settings = settings
                self.provider = SimpleNamespace(scene_prompt_required=False)

            async def generate_panel_image(self, *args, **kwargs):
                path = tmp_path / "media" / "panel-1.png"
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(b"png-bytes")
                return "panel-1.png", "mock-prompt"

        class FakeStorage:
            def save_bytes(self, data, prefix="panel", ext=".png"):
                path = tmp_path / "media" / f"{prefix}{ext}"
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(data)
                return str(path)

            def get_file_url(self, path):
                return f"/media/{path}"

            def delete(self, path):
                pass

        async def run_worker():
            await execute_comic_job(
                {
                    "settings": settings,
                    "session_factory": app.state.db_session_factory,
                    "storyboard_agent": FakeStoryboardAgent(),
                    "image_service": FakeImageService(),
                    "composer": SimpleNamespace(),
                    "storage": FakeStorage(),
                    "embedding_provider": None,
                    "wechat_subscribe_client": mock_wx,
                },
                job_id,
            )

        asyncio.run(run_worker())
        assert len(sent_calls) == 1
        sent = sent_calls[0]["body"]
        assert sent["touser"] == "openid-bound-1"
        assert sent["miniprogram_state"] == "trial"
        assert sent["page"] == f"pages/diary/index?id={job_id}"
        assert sent["data"]["thing1"]["value"] == "《江边晚风》已生成"

        status_resp = client.get(f"/api/v1/jobs/{job_id}", headers=headers)
        assert status_resp.status_code == 200
        assert status_resp.json()["status"] == "done"

        asyncio.run(mock_wx.aclose())


@pytest.mark.parametrize("outage", [False, True])
def test_subscribe_already_done_job_delivers_immediately_and_idempotently(tmp_path, outage):
    clear_token_cache()
    sent_calls: list[dict] = []
    settings = Settings(
        TESTING=True,
        ARQ_INLINE=True,
        WECHAT_APP_ID="wx_app_3",
        WECHAT_APP_SECRET="wx_sec_3",
        DATABASE_URL=f"sqlite+aiosqlite:///{(tmp_path / 'sub_done.db').as_posix()}",
        TEMP_MEDIA_DIR=tmp_path / "media",
    )
    app = create_app(settings)

    with TestClient(app) as client:
        mock_wx = _make_mock_wechat_client(sent_calls, outage=outage)
        app.state.wechat_subscribe_client = mock_wx

        async def seed():
            async with app.state.db_session_factory() as session:
                user = User(wechat_openid="openid-done-1", nickname="DoneUser")
                session.add(user)
                await session.flush()
                job = Job(
                    user_id=user.id,
                    type="comic",
                    status="done",
                    stage="done",
                    progress=1.0,
                    request_json={"text": "已经完成的一篇日记"},
                    result_json={"title": "晴朗午后"},
                    finished_at=datetime(2026, 12, 13, 15, 45, tzinfo=timezone.utc),
                )
                session.add(job)
                await session.commit()
                return user.id, job.id

        user_id, job_id = asyncio.run(seed())
        token, _ = create_token(user_id, "access", settings)
        headers = {"Authorization": f"Bearer {token}"}

        if outage:
            failed = client.post(f"/api/v1/jobs/{job_id}/subscribe", headers=headers, json={})
            assert not failed.json()["delivered"]
            assert failed.json()["reason"] == "wechat_network_error"

        first = client.post(
            f"/api/v1/jobs/{job_id}/subscribe",
            headers=headers,
            json={"miniprogram_state": "formal", "template_id": "forged_template"},
        )
        assert first.status_code == 200
        assert first.json() == {
            "job_id": job_id,
            "subscribed": True,
            "delivered": True,
            "reason": None,
        }
        assert len(sent_calls) == 1 + int(outage)
        assert sent_calls[-1]["body"]["template_id"] == settings.WECHAT_DIARY_READY_TEMPLATE_ID
        assert sent_calls[0]["body"]["data"]["thing1"]["value"] == "《晴朗午后》已生成"

        second = client.post(
            f"/api/v1/jobs/{job_id}/subscribe",
            headers=headers,
            json={"miniprogram_state": "formal"},
        )
        assert second.status_code == 200
        assert second.json()["reason"] == "already_delivered"
        assert len(sent_calls) == 1 + int(outage)

        asyncio.run(mock_wx.aclose())


def test_subscribe_guest_user_returns_wechat_binding_required(tmp_path):
    clear_token_cache()
    sent_calls: list[dict] = []
    settings = Settings(
        TESTING=True,
        ARQ_INLINE=True,
        WECHAT_APP_ID="wx_app_4",
        WECHAT_APP_SECRET="wx_sec_4",
        DATABASE_URL=f"sqlite+aiosqlite:///{(tmp_path / 'sub_guest.db').as_posix()}",
        TEMP_MEDIA_DIR=tmp_path / "media",
    )
    app = create_app(settings)

    with TestClient(app) as client:
        mock_wx = _make_mock_wechat_client(sent_calls)
        app.state.wechat_subscribe_client = mock_wx

        reg = client.post("/api/v1/auth/register", json={"email": "guest_sub@example.com", "password": "Password123!"})
        assert reg.status_code == 201
        headers = {"Authorization": f"Bearer {reg.json()['access_token']}"}
        user_id = reg.json()["user_id"]

        async def seed_job():
            async with app.state.db_session_factory() as session:
                job = Job(user_id=user_id, type="comic", status="running", stage="rendering", request_json={"text": "测试访客"})
                session.add(job)
                await session.commit()
                return job.id

        job_id = asyncio.run(seed_job())
        resp = client.post(
            f"/api/v1/jobs/{job_id}/subscribe",
            headers=headers,
            json={"miniprogram_state": "developer"},
        )
        assert resp.status_code == 200
        assert resp.json() == {
            "job_id": job_id,
            "subscribed": False,
            "delivered": False,
            "reason": "wechat_binding_required",
        }
        assert len(sent_calls) == 0

        asyncio.run(mock_wx.aclose())

def test_concurrent_sends_share_cold_token_and_refresh():
    clear_token_cache()
    settings = Settings(TESTING=True, WECHAT_APP_ID="concurrent", WECHAT_APP_SECRET="test")
    fetches = []

    async def handler(request):
        if request.url.path.endswith("/stable_token"):
            fetches.append(json.loads(request.content)["force_refresh"])
            await asyncio.sleep(0.02)
            return httpx.Response(200, json={"access_token": str(len(fetches))})
        code = 40001 if request.url.params["access_token"] == "1" else 0
        return httpx.Response(200, json={"errcode": code})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await asyncio.gather(*(
                send_diary_ready_notification(settings, openid="test", job_id=str(i), client=client)
                for i in range(5)
            ))

    assert asyncio.run(run()) == [(True, None)] * 5
    assert fetches == [False, True]


def test_delivery_claim_excludes_concurrent_request(tmp_path):
    clear_token_cache()
    settings = Settings(
        TESTING=True, ARQ_INLINE=True, WECHAT_APP_ID="claim", WECHAT_APP_SECRET="test",
        DATABASE_URL=f"sqlite+aiosqlite:///{(tmp_path / 'claim.db').as_posix()}",
        TEMP_MEDIA_DIR=tmp_path / "media",
    )
    app = create_app(settings)

    async def run():
        started, release = asyncio.Event(), asyncio.Event()

        async def handler(request):
            if request.url.path.endswith("/stable_token"):
                return httpx.Response(200, json={"access_token": "test"})
            started.set()
            await asyncio.wait_for(release.wait(), 5)
            return httpx.Response(200, json={"errcode": 0})

        async with app.state.db_session_factory() as session:
            owner = User(wechat_openid="test", nickname="Test")
            session.add(owner)
            await session.flush()
            job = Job(user_id=owner.id, type="comic", status="done", stage="done")
            session.add(job)
            await session.commit()
            job_id = job.id

        async def deliver():
            async with app.state.db_session_factory() as db:
                return await deliver_job_notification(
                    db, settings, job_id=job_id, openid="test", miniprogram_state="trial", client=client,
                )

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            first = asyncio.create_task(deliver())
            await asyncio.wait_for(started.wait(), 5)
            assert await deliver() == (False, "delivery_in_progress")
            release.set()
            assert await first == (True, None)
            assert await deliver() == (True, "already_delivered")

    with TestClient(app):
        asyncio.run(run())


def test_comic_job_creation_and_retry_default_on_subscribe_and_opt_out(tmp_path):
    clear_token_cache()
    settings = Settings(
        TESTING=True,
        ARQ_INLINE=False,
        WECHAT_APP_ID="wx_app_default",
        WECHAT_APP_SECRET="wx_sec_default",
        DATABASE_URL=f"sqlite+aiosqlite:///{(tmp_path / 'sub_default.db').as_posix()}",
        TEMP_MEDIA_DIR=tmp_path / "media",
    )
    app = create_app(settings)

    with TestClient(app) as client:
        class FakePool:
            def __init__(self):
                self.enqueued = []

            async def enqueue_job(self, name, job_id):
                self.enqueued.append((name, job_id))
                return SimpleNamespace(job_id=job_id)

            async def aclose(self):
                pass

        app.state.arq_pool = FakePool()

        async def seed_user():
            async with app.state.db_session_factory() as session:
                user = User(wechat_openid="openid-default-1", nickname="DefaultUser")
                session.add(user)
                await session.commit()
                return user.id

        user_id = asyncio.run(seed_user())
        token, _ = create_token(user_id, "access", settings)
        headers = {"Authorization": f"Bearer {token}"}

        entry_resp = client.post(
            "/api/v1/entries/text",
            headers={**headers, "Idempotency-Key": "entry-default-1"},
            json={
                "local_id": "entry-default-1",
                "text": "今天和朋友在公园喝了热咖啡，阳光特别舒服。",
                "entry_date": "2026-12-14T12:00:00+08:00",
                "timezone": "Asia/Shanghai",
            },
        )
        assert entry_resp.status_code == 201
        entry_id = entry_resp.json()["id"]

        # Default-on: omit notify_on_complete -> subscribe_notification populated automatically
        job_resp = client.post(
            f"/api/v1/entries/{entry_id}/comic-jobs",
            headers={**headers, "Idempotency-Key": "job-default-1"},
            json={"miniprogram_state": "trial"},
        )
        assert job_resp.status_code == 202
        job_id_default = job_resp.json()["job_id"]

        # Explicit opt-out: notify_on_complete=False -> no subscribe_notification
        opt_out_resp = client.post(
            f"/api/v1/entries/{entry_id}/comic-jobs",
            headers={**headers, "Idempotency-Key": "job-optout-1"},
            json={"notify_on_complete": False, "miniprogram_state": "developer"},
        )
        assert opt_out_resp.status_code == 202
        job_id_opt_out = opt_out_resp.json()["job_id"]

        async def inspect_and_mark_failed():
            async with app.state.db_session_factory() as session:
                job_default = await session.get(Job, job_id_default)
                job_opt_out = await session.get(Job, job_id_opt_out)
                assert job_default is not None and job_opt_out is not None
                assert job_default.request_json["subscribe_notification"] == {
                    "template_id": settings.WECHAT_DIARY_READY_TEMPLATE_ID,
                    "miniprogram_state": "trial",
                    "sent": False,
                }
                assert "subscribe_notification" not in job_opt_out.request_json

                # Simulate failed opt-out job with stale sent=True, then retry with default notify_on_complete=True
                job_opt_out.status = "failed"
                job_opt_out.stage = "failed"
                job_opt_out.request_json = {
                    **job_opt_out.request_json,
                    "notify_on_complete": True,
                    "subscribe_notification": {
                        "template_id": settings.WECHAT_DIARY_READY_TEMPLATE_ID,
                        "miniprogram_state": "developer",
                        "sent": True,
                    },
                }
                await session.commit()

        asyncio.run(inspect_and_mark_failed())

        retry_resp = client.post(
            f"/api/v1/jobs/{job_id_opt_out}/retry",
            headers=headers,
            json={"notify_on_complete": True, "miniprogram_state": "developer"},
        )
        assert retry_resp.status_code == 202

        async def verify_retried():
            async with app.state.db_session_factory() as session:
                retried = await session.get(Job, job_id_opt_out)
                assert retried is not None
                assert retried.status == "queued"
                assert retried.request_json["subscribe_notification"] == {
                    "template_id": settings.WECHAT_DIARY_READY_TEMPLATE_ID,
                    "miniprogram_state": "developer",
                    "sent": False,
                }

        asyncio.run(verify_retried())


def test_send_diary_ready_notification_handles_43101_gracefully():
    clear_token_cache()
    settings = Settings(TESTING=True, WECHAT_APP_ID="wx_43101", WECHAT_APP_SECRET="sec")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/cgi-bin/stable_token"):
            return httpx.Response(200, json={"access_token": "tok-43101", "expires_in": 7200})
        return httpx.Response(200, json={"errcode": 43101, "errmsg": "user refuse to accept the msg"})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            return await send_diary_ready_notification(
                settings,
                openid="openid-no-quota",
                job_id="job-43101",
                client=client,
            )

    ok, reason = asyncio.run(run())
    assert ok is False
    assert reason == "wechat_err_43101"
