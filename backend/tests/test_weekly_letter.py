import asyncio
from datetime import date, datetime, timedelta, timezone
from fastapi.testclient import TestClient

from voonie.backend.app.core.config import Settings
from voonie.backend.app.db.models import DiaryEntry, User
from voonie.backend.app.main import create_app
from voonie.backend.app.services.weekly_letter_service import build_weekly_letter, compute_companion_growth


def test_companion_growth_stages_and_streaks():
    d0 = date(2026, 12, 13)
    growth = compute_companion_growth(
        [date(2026, 12, 13), date(2026, 12, 12), date(2026, 12, 11)],
        ["开心", "平静", "治愈"],
        total_diaries=3,
        today=d0,
    )
    assert growth["streak_days"] == 3
    assert growth["stage"] == "陪伴伙伴"
    assert "暖茶杯" in growth["unlocked_items"]
    assert "银杏书签" in growth["unlocked_items"]
    assert "彩虹贴纸" in growth["unlocked_items"]


def test_weekly_letter_and_growth_endpoints_isolated_per_user(tmp_path):
    settings = Settings(
        TESTING=True,
        ARQ_INLINE=True,
        DATABASE_URL=f"sqlite+aiosqlite:///{(tmp_path / 'weekly.db').as_posix()}",
        TEMP_MEDIA_DIR=tmp_path / "media",
    )
    with TestClient(create_app(settings)) as client:
        reg1 = client.post("/api/v1/auth/register", json={"email": "week1@example.com", "password": "Password123!"})
        assert reg1.status_code == 201
        h1 = {"Authorization": f"Bearer {reg1.json()['access_token']}"}

        reg2 = client.post("/api/v1/auth/register", json={"email": "week2@example.com", "password": "Password123!"})
        assert reg2.status_code == 201
        h2 = {"Authorization": f"Bearer {reg2.json()['access_token']}"}

        now_iso = datetime.now(timezone.utc).isoformat()
        e1 = client.post(
            "/api/v1/entries/text",
            headers={**h1, "Idempotency-Key": "wk-1"},
            json={"text": "今天和朋友在公园喝了热咖啡，心情很放松。", "entry_date": now_iso, "timezone": "Asia/Shanghai", "local_id": "wk-1"},
        )
        assert e1.status_code == 201

        r1 = client.get("/api/v1/pet/weekly-letter?days=7", headers=h1)
        assert r1.status_code == 200
        body1 = r1.json()
        assert body1["entry_count"] == 1
        assert body1["active_days"] == 1
        assert len(body1["highlights"]) == 1
        assert "今天和朋友在公园喝了热咖啡" in body1["letter_body"]

        # User 2 must see 0 entries (strict user isolation)
        r2 = client.get("/api/v1/pet/weekly-letter?days=7", headers=h2)
        assert r2.status_code == 200
        body2 = r2.json()
        assert body2["entry_count"] == 0

        g1 = client.get("/api/v1/pet/companion-growth", headers=h1)
        assert g1.status_code == 200
        assert g1.json()["total_diaries"] >= 1
        assert "暖茶杯" in g1.json()["unlocked_items"]

def test_growth_uses_nearest_milestone_and_ignores_future_streaks():
    today = date(2026, 12, 13)
    dates = [today + timedelta(days=i) for i in (-1, 0, 1, 2, 30)]
    for total in range(101):
        growth = compute_companion_growth(dates, [], total, today=today)
        assert growth["streak_days"] == 2
        expected = next((x for x in (1, 3, 7, 15, 30) if x > total), total + 7)
        assert growth["next_milestone"] == expected


def test_weekly_letter_counts_long_history_and_shanghai_boundaries(tmp_path):
    app = create_app(Settings(
        TESTING=True, ARQ_INLINE=True,
        DATABASE_URL=f"sqlite+aiosqlite:///{(tmp_path / 'history.db').as_posix()}",
        TEMP_MEDIA_DIR=tmp_path / "media",
    ))

    async def run():
        async with app.state.db_session_factory() as db:
            user = User(device_id="history")
            db.add(user)
            await db.flush()
            midnight = datetime(2026, 12, 12, 16, tzinfo=timezone.utc)
            for i in range(205):
                db.add(DiaryEntry(
                    user_id=user.id, local_id=str(i), input_type="text", redacted_text="历史记录",
                    entry_date=midnight - timedelta(days=i),
                ))
            await db.commit()
            return await build_weekly_letter(db, user.id, now=midnight, days=7)

    with TestClient(app):
        letter = asyncio.run(run())
        assert letter["entry_count"] == 7
        assert letter["companion_growth"]["total_diaries"] == 205
        assert letter["companion_growth"]["streak_days"] == 205
