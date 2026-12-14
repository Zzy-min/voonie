from datetime import datetime, timezone
from fastapi.testclient import TestClient

from voonie.backend.app.core.config import Settings
from voonie.backend.app.main import create_app


def test_text_entry_appears_in_diaries_and_supports_get_edit_delete(tmp_path):
    settings = Settings(
        TESTING=True,
        ARQ_INLINE=True,
        DATABASE_URL=f"sqlite+aiosqlite:///{(tmp_path / 'quick_note.db').as_posix()}",
        TEMP_MEDIA_DIR=tmp_path / "media",
    )
    with TestClient(create_app(settings)) as client:
        reg = client.post("/api/v1/auth/register", json={"email": "note@example.com", "password": "Password123!"})
        assert reg.status_code == 201
        headers = {"Authorization": f"Bearer {reg.json()['access_token']}"}

        created = client.post(
            "/api/v1/entries/text",
            headers={**headers, "Idempotency-Key": "note-k1"},
            json={
                "text": "今晚的风很舒服，简单记一笔就睡觉。",
                "entry_date": datetime.now(timezone.utc).isoformat(),
                "timezone": "Asia/Shanghai",
                "local_id": "note-k1",
            },
        )
        assert created.status_code == 201
        entry_id = created.json()["id"]
        note_id = f"note-{entry_id}"

        listed = client.get("/api/v1/diaries", headers=headers)
        assert listed.status_code == 200
        diaries = listed.json()
        assert any(d["job_id"] == note_id and "今晚的风很舒服" in d["organized_diary"] for d in diaries)

        detail = client.get(f"/api/v1/diaries/{note_id}", headers=headers)
        assert detail.status_code == 200
        assert detail.json()["entry_id"] == entry_id

        edited = client.put(
            f"/api/v1/diaries/{note_id}",
            headers=headers,
            json={"title": "夜风", "content": "今晚的风真的很舒服。", "expected_version": 0},
        )
        assert edited.status_code == 200
        assert edited.json()["organized_diary"] == "今晚的风真的很舒服。"

        assert edited.json()["edit_version"] == 1
        for stale_version in (0, 999):
            stale = client.patch(
                f"/api/v1/diaries/{note_id}", headers=headers,
                json={"title": "旧标题", "content": "不能覆盖", "expected_version": stale_version},
            )
            assert stale.status_code == 409
        detail = client.get(f"/api/v1/diaries/{note_id}", headers=headers).json()
        listed = client.get("/api/v1/diaries?limit=1", headers=headers).json()[0]
        for item in (detail, listed):
            assert item["title"] == "夜风"
            assert item["organized_diary"] == "今晚的风真的很舒服。"
            assert item["edit_version"] == 1

        deleted = client.delete(f"/api/v1/diaries/{note_id}", headers=headers)
        assert deleted.status_code == 204
        assert client.get(f"/api/v1/diaries/{note_id}", headers=headers).status_code == 404
