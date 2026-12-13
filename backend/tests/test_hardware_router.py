from fastapi.testclient import TestClient

from voonie.backend.app.core.config import Settings
from voonie.backend.app.main import create_app


def test_hardware_router_is_gated_when_disabled(tmp_path):
    settings = Settings(
        TESTING=True,
        ARQ_INLINE=True,
        HARDWARE_ENABLED=False,
        DATABASE_URL=f"sqlite+aiosqlite:///{(tmp_path / 'hw_off.db').as_posix()}",
        TEMP_MEDIA_DIR=tmp_path / "media",
    )
    with TestClient(create_app(settings)) as client:
        res = client.post("/api/v1/hardware/pairings", json={"name": "Vonnie Desk"})
        assert res.status_code == 503
        assert res.json()["error"]["code"] == "hardware_disabled"


def test_hardware_router_pairing_and_claim_when_enabled(tmp_path):
    settings = Settings(
        TESTING=True,
        ARQ_INLINE=True,
        HARDWARE_ENABLED=True,
        DATABASE_URL=f"sqlite+aiosqlite:///{(tmp_path / 'hw_on.db').as_posix()}",
        TEMP_MEDIA_DIR=tmp_path / "media",
    )
    with TestClient(create_app(settings)) as client:
        pair = client.post("/api/v1/hardware/pairings", json={"name": "Vonnie Desk"})
        assert pair.status_code == 201
        pdata = pair.json()
        assert pdata["device_token"].startswith("hw_")
        assert len(pdata["pairing_code"]) == 8

        reg = client.post("/api/v1/auth/register", json={"email": "hw@example.com", "password": "Password123!"})
        assert reg.status_code == 201
        headers = {"Authorization": f"Bearer {reg.json()['access_token']}"}

        claim = client.post("/api/v1/hardware/claim", headers=headers, json={"code": pdata["pairing_code"]})
        assert claim.status_code == 200
        assert claim.json()["state"] == "bound"
