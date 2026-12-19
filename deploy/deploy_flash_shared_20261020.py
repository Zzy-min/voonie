"""Deploy the approved Flash candidate; no cloud image requests or DB writes."""

from datetime import datetime, timezone
from contextlib import contextmanager
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import subprocess
import sys
import time
import urllib.request

from dotenv import dotenv_values

BASE = Path("/opt/sites/vonnie.xyz")
SERVICE = "voonie-backend.service"
FILES = (
    "backend/app/core/config.py",
    "backend/app/providers/image.py",
    "backend/app/services/image_gen_service.py",
)
PROTECTED = (
    "backend/app/services/prompt_builder.py",
    "backend/app/workers/comic_job.py",
    "backend/app/workers/panel_retry_job.py",
    "backend/app/routers/diary_router.py",
    "backend/app/services/identity_portrait_cache.py",
    "backend/app/providers/dashscope_image.py",
)
ENV_CHANGES = {
    "IMAGE_PROVIDER": "ark",
    "ARK_IMAGE_MODEL": "doubao-seedream-5-0-flash-260915",
    "ARK_IDENTITY_ENABLED": "true",
}


@contextmanager
def deployment_lock():
    import fcntl  # Linux target only; local tests inject a non-network lock stub.

    with (BASE / "backups/.deployment.lock").open("a+b") as lock:
        try:
            fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise RuntimeError("Another deployment is already active") from error
        try:
            yield
        finally:
            fcntl.flock(lock.fileno(), fcntl.LOCK_UN)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def control(action):
    subprocess.run(
        ["systemctl", action, SERVICE], check=True, capture_output=True, timeout=45
    )


def idle():
    with sqlite3.connect(f"file:{BASE}/backend/voonie.db?mode=ro", uri=True) as db:
        jobs = db.execute(
            "SELECT count(*) FROM jobs WHERE status IN ('queued','running')"
        ).fetchone()[0]
        voices = db.execute(
            "SELECT count(*) FROM diary_entries WHERE status='processing' AND datetime(audio_delete_after)>datetime('now')"
        ).fetchone()[0]
    if jobs or voices:
        raise RuntimeError("Active work; deployment deferred")


def database_backup(target):
    with sqlite3.connect(f"file:{BASE}/backend/voonie.db?mode=ro", uri=True) as source:
        with sqlite3.connect(target) as destination:
            source.backup(destination)
            if destination.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                raise RuntimeError("Backup integrity failed")


def env_replacement(original):
    before = dotenv_values(stream=io.StringIO(original.decode()), interpolate=False)
    data = original
    for key, value in ENV_CHANGES.items():
        line = f"{key}={value}".encode()
        pattern = rb"(?mi)^[ \t]*(?:export[ \t]+)?" + key.encode() + rb"[ \t]*=[^\r\n]*"
        data, count = re.subn(pattern, lambda _: line, data)
        if count > 1:
            raise RuntimeError("Duplicate target environment assignment")
        if not count:
            data += (b"" if data.endswith(b"\n") else b"\n") + line + b"\n"
    after = dotenv_values(stream=io.StringIO(data.decode()), interpolate=False)
    if {k: v for k, v in before.items() if k.upper() not in ENV_CHANGES} != {
        k: v for k, v in after.items() if k.upper() not in ENV_CHANGES
    }:
        raise RuntimeError("Unrelated environment value changed")
    if any(after.get(key) != value for key, value in ENV_CHANGES.items()):
        raise RuntimeError("Target environment value mismatch")
    return data


def load_candidate(candidate):
    manifest = json.loads((candidate / "manifest.json").read_text())
    if set(manifest["files"]) != set(FILES) or set(manifest["expected"]) != set(
        FILES + PROTECTED + ("backend/.env",)
    ):
        raise RuntimeError("Unexpected manifest paths")
    for relative, expected in manifest["expected"].items():
        if (BASE / relative).is_symlink() or digest(BASE / relative) != expected:
            raise RuntimeError("Live baseline changed: " + relative)
    for relative, expected in manifest["files"].items():
        data = (candidate / relative).read_bytes()
        if hashlib.sha256(data).hexdigest() != expected:
            raise RuntimeError("Candidate checksum mismatch")
        compile(data, relative, "exec")
    return manifest


def prepare(candidate):
    manifest = load_candidate(candidate)
    idle()
    replacement = env_replacement((BASE / "backend/.env").read_bytes())
    # Verify the replacement can be built, but never persist credentials in staging.
    assert replacement
    backup = (
        BASE
        / "backups"
        / ("flash-shared-" + datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S-%f"))
    )
    backup.mkdir(mode=0o700)
    for relative in FILES + ("backend/.env",):
        saved = backup / relative
        saved.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(BASE / relative, saved)
    os.chmod(backup / "backend/.env", 0o600)
    database_backup(backup / "voonie.db")
    # This public subset may be copied to the PC; full secrets stay server-side.
    values = dotenv_values(backup / "backend/.env")
    public = {
        key: values.get(key)
        for key in (*ENV_CHANGES, "DASHSCOPE_IDENTITY_ENABLED", "ARQ_INLINE")
    }
    (backup / "configuration-public.json").write_text(json.dumps(public, indent=2))
    names = (*FILES, "voonie.db", "configuration-public.json")
    public_manifest = {
        "files": {name: digest(backup / name) for name in names},
        "server_backup": str(backup),
        "database_integrity": "ok",
        "full_environment_server_only": True,
    }
    (backup / "public-backup.json").write_text(json.dumps(public_manifest, indent=2))
    (backup / "manifest.json").write_text(json.dumps(manifest, indent=2))
    return {"status": "prepared", "backup": str(backup), "public": public_manifest}


def atomic_write(path, data, metadata):
    pending = path.with_name(path.name + ".flash-shared-pending")
    with pending.open("xb") as output:
        output.write(data)
        output.flush()
        os.fsync(output.fileno())
    os.chown(pending, metadata.st_uid, metadata.st_gid)
    os.chmod(pending, metadata.st_mode & 0o777)
    os.replace(pending, path)


def offline_check():
    code = """import asyncio,base64,json,httpx
from voonie.backend.app.core.config import settings
from voonie.backend.app.providers.image import get_image_provider
from voonie.backend.app.services.image_gen_service import ImageGenService
from voonie.backend.app.models.schemas import CharacterConfig,ComicPanel
from voonie.backend.app.services.prompt_builder import build_panel_prompt
assert settings.IMAGE_PROVIDER=='ark' and settings.ARK_IDENTITY_ENABLED and settings.ARQ_INLINE
assert settings.ARK_IMAGE_MODEL=='doubao-seedream-5-0-flash-260915'
assert hasattr(settings,'HARDWARE_ENABLED') and hasattr(settings,'HARDWARE_AUTO_COMIC_ENABLED')
seen=[]
def handle(request):
    p=json.loads(request.content);seen.append(p)
    assert p['size']=='2048x1536' and p['optimize_prompt_options']=={'mode':'standard'}
    assert p['watermark'] is False and 'seed' not in p
    assert ('stream' not in p and 'sequential_image_generation' not in p) if p['model'].startswith('doubao-seedream-5-0-flash') else (p['stream'] is False and p['sequential_image_generation']=='disabled')
    return httpx.Response(200,json={'data':[{'b64_json':base64.b64encode(b'offline-image').decode()}]})
async def run():
    async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
        provider=get_image_provider(settings,client)
        assert type(provider).__name__=='ArkImageProvider' and provider.scene_prompt_required
        assert provider.identity_model=='ark:'+settings.ARK_IMAGE_MODEL
        await provider.generate('offline synthetic prompt',ref_image=b'identity',seed=1)
        settings.ARK_IMAGE_MODEL='doubao-seedream-4-0-250828'
        assert provider.scene_prompt_required and provider.identity_model.endswith(settings.ARK_IMAGE_MODEL)
        await provider.generate('offline synthetic prompt',ref_image=b'identity',seed=1)
asyncio.run(run())
assert seen[0]['prompt']==seen[1]['prompt'] and seen[0]['image']==seen[1]['image']
panel=ComicPanel(panel_id=1,scene_desc='厨房',character_action='低头看锅，拿筷子搅面')
prompt=build_panel_prompt(panel,CharacterConfig(),'watercolor',use_ref=True,scene_first=True)
assert '身体动作、视线方向和表情必须由本张动作决定' in prompt
"""
    result = subprocess.run(
        ["runuser", "-u", "voling", "--", str(BASE / "venv/bin/python"), "-c", code],
        env={**os.environ, "PYTHONPATH": f"{BASE}:{BASE}/backend"},
        capture_output=True,
        timeout=25,
    )
    if result.returncode:
        raise RuntimeError("Offline candidate configuration/provider check failed")


def ready():
    for _ in range(20):
        try:
            with urllib.request.urlopen(
                "http://172.17.0.1:18390/health/ready", timeout=1
            ) as response:
                payload = json.load(response)
                if (
                    payload.get("status") == "ready"
                    and payload.get("checks", {}).get("database") == "ok"
                ):
                    return
        except (OSError, ValueError):
            pass
        time.sleep(1)
    raise RuntimeError("Readiness did not recover")


def runtime_check():
    pid = subprocess.check_output(
        ["systemctl", "show", SERVICE, "-p", "MainPID", "--value"], text=True
    ).strip()
    values = dict(
        item.split("=", 1)
        for item in (Path("/proc") / pid / "environ").read_bytes().decode().split("\0")
        if "=" in item
    )
    if any(values.get(key) != value for key, value in ENV_CHANGES.items()):
        raise RuntimeError("Runtime environment did not switch")


def apply(candidate, backup, *, update_environment=True):
    if (
        backup.parent.resolve() != (BASE / "backups").resolve()
        or not backup.name.startswith("flash-shared-")
        or backup.is_symlink()
    ):
        raise RuntimeError("Unexpected backup location")
    manifest = load_candidate(candidate)
    if json.loads((backup / "manifest.json").read_text()) != manifest:
        raise RuntimeError("Backup manifest mismatch")
    public = json.loads((backup / "public-backup.json").read_text())
    ack = json.loads((backup / "local-backup-confirmed.json").read_text())
    if ack != public:
        raise RuntimeError("Local backup not verified")
    for relative in FILES + ("backend/.env",):
        if digest(backup / relative) != manifest["expected"][relative]:
            raise RuntimeError("Original backup checksum mismatch")
    idle()
    modified, metadata = [], {}
    try:
        control("stop")
        idle()
        load_candidate(candidate)
        # Fresh stopped-service snapshot supplements the verified PC snapshot.
        database_backup(backup / "voonie-at-switch.db")
        data = {name: (candidate / name).read_bytes() for name in FILES}
        if update_environment:
            data["backend/.env"] = env_replacement((BASE / "backend/.env").read_bytes())
        for relative, content in data.items():
            target = BASE / relative
            metadata[relative] = target.stat()
            modified.append(relative)
            atomic_write(target, content, metadata[relative])
        offline_check()
        control("start")
        ready()
        runtime_check()
        for relative, expected in manifest["files"].items():
            if digest(BASE / relative) != expected:
                raise RuntimeError("Deployed checksum mismatch")
        for relative in PROTECTED:
            if digest(BASE / relative) != manifest["expected"][relative]:
                raise RuntimeError("Protected code changed")
        if (
            not update_environment
            and digest(BASE / "backend/.env") != manifest["expected"]["backend/.env"]
        ):
            raise RuntimeError("Environment unexpectedly changed")
        receipt = {
            "status": "deployed",
            "backup": str(backup),
            "settings": ENV_CHANGES,
            "files": manifest["files"],
            "ready": True,
            "runtime_verified": True,
            "database_backup_integrity": "ok",
            "paid_requests": 0,
            "local_backup_verified_before_switch": True,
            "environment_unchanged": not update_environment,
        }
        (backup / "receipt.json").write_text(json.dumps(receipt, indent=2))
        return receipt
    except BaseException:
        if modified:
            control("stop")
            for relative in reversed(modified):
                target = BASE / relative
                shutil.copy2(backup / relative, target)
                stat = metadata[relative]
                os.chown(target, stat.st_uid, stat.st_gid)
                os.chmod(target, stat.st_mode & 0o777)
        control("start")
        ready()
        raise


if __name__ == "__main__":
    os.umask(0o077)
    phase, directory, *remaining = sys.argv[1:]
    candidate = Path(directory).resolve()
    with deployment_lock():
        if phase == "prepare" and not remaining:
            result = prepare(candidate)
        elif phase == "apply" and len(remaining) == 1:
            result = apply(candidate, Path(remaining[0]))
        else:
            raise RuntimeError("Expected prepare or apply phase")
    print(json.dumps(result), flush=True)
