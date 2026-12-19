"""Apply the reviewed Voling-only code/service changes, retaining rollback data."""
import datetime
import grp
import hashlib
import json
import os
from pathlib import Path
import pwd
import shutil
import sqlite3
import subprocess
import sys
import time

BASE = Path("/opt/sites/vonnie.xyz")
FILES = ("backend/app/core/config.py", "backend/app/providers/asr.py", "backend/app/main.py")
DROP = Path("/etc/systemd/system/voonie-backend.service.d/90-voling-optimization.conf")


def run(*args):
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout


def main():
    os.umask(0o077)
    stage = Path(sys.argv[1]).resolve()
    assert stage.is_relative_to(Path("/root"))
    with sqlite3.connect(f"file:{BASE}/backend/voonie.db?mode=ro", uri=True) as db:
        active = db.execute("SELECT count(*) FROM jobs WHERE status IN ('queued','running')").fetchone()[0]
        voice = db.execute("SELECT count(*) FROM diary_entries WHERE status='processing' AND datetime(audio_delete_after)>datetime('now')").fetchone()[0]
    if active or voice:
        raise RuntimeError("Active user work; defer restart")
    assert not DROP.exists(), "Inspect existing drop-in before changing it"
    for relative in FILES:
        if not (stage / relative).is_file():
            raise RuntimeError("Incomplete staged release")
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    backup = BASE / "backups" / ("optimization-app-" + stamp)
    backup.mkdir(mode=0o700)
    permissions = []
    paths = [BASE / "backend", BASE / "backend/.env", BASE / "backend/voonie.db", BASE / "backend/temp_media"]
    paths.extend((BASE / "backend/temp_media").rglob("*"))
    for path in paths:
        if path.is_symlink():
            raise RuntimeError("Unexpected symlink in writable data")
        stat = path.stat()
        permissions.append([str(path), stat.st_uid, stat.st_gid, stat.st_mode & 0o777])
    (backup / "permissions.json").write_text(json.dumps(permissions))
    for relative in FILES:
        target = backup / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(BASE / relative, target)
    shutil.copy2("/etc/systemd/system/voonie-backend.service", backup / "voonie-backend.service")
    try:
        pwd.getpwnam("voling")
    except KeyError:
        run("useradd", "--system", "--home-dir", "/var/lib/voling", "--create-home", "--shell", "/usr/sbin/nologin", "voling")
    uid, gid = pwd.getpwnam("voling").pw_uid, grp.getgrnam("voling").gr_gid
    cache = BASE / "model-cache/hub"
    if not cache.exists():
        cache.parent.mkdir(mode=0o755, exist_ok=True)
        os.chmod(cache.parent, 0o755)
        # Same-filesystem hard links preserve the model without extra disk space.
        shutil.copytree("/root/.cache/huggingface/hub", cache, symlinks=True, copy_function=os.link)
    snapshots = list((cache / "models--Systran--faster-whisper-small/snapshots").iterdir())
    model = snapshots[0]
    run("runuser", "-u", "voling", "--", "test", "-r", str(model / "model.bin"))
    def apply_changes():
        for path in paths:
            if path == BASE / "backend":
                os.chown(path, 0, gid); os.chmod(path, 0o775)
            elif path == BASE / "backend/.env":
                os.chown(path, 0, gid); os.chmod(path, 0o640)
            else:
                os.chown(path, uid, gid); os.chmod(path, 0o750 if path.is_dir() else 0o600)
        DROP.parent.mkdir(parents=True, exist_ok=True)
        DROP.write_text(f"""[Service]
    User=voling
    Group=voling
    UMask=0077
    Environment=LOCAL_ASR_CPU_THREADS=1
    Environment=LOCAL_ASR_MAX_PENDING=2
    Environment=INLINE_JOB_CONCURRENCY=1
    Environment=LOCAL_ASR_MODEL={model}
    Environment=OMP_NUM_THREADS=1
    Environment=OPENBLAS_NUM_THREADS=1
    Environment=MKL_NUM_THREADS=1
    Environment=HF_HUB_OFFLINE=1
    Environment=HF_HOME={BASE}/model-cache
    ProtectSystem=strict
    ProtectHome=true
    ReadWritePaths={BASE}/backend /var/lib/voling
    ReadOnlyPaths={BASE}/backend/app {BASE}/backend/alembic {BASE}/backend/.env
    MemoryHigh=900M
    MemoryMax=1400M
    MemorySwapMax=1G
    CPUWeight=80
    TimeoutStopSec=90
    """)
        for relative in FILES:
            shutil.copyfile(stage / relative, BASE / relative)
    def ready():
        try:
            result = run("curl", "-fsS", "--max-time", "3", "http://172.17.0.1:18390/health/ready")
            return json.loads(result).get("status") == "ready"
        except Exception:
            return False
    try:
        apply_changes()
        run("systemctl", "daemon-reload")
        run("systemctl", "restart", "voonie-backend.service")
        for _ in range(30):
            if ready():
                break
            time.sleep(1)
        if not ready():
            raise RuntimeError("Post-deployment readiness failed")
    except BaseException:
        for relative in FILES:
            shutil.copy2(backup / relative, BASE / relative)
        if DROP.exists():
            DROP.rename(backup / "disabled-optimization.conf")
        for path, old_uid, old_gid, mode in permissions:
            os.chown(path, old_uid, old_gid); os.chmod(path, mode)
        run("systemctl", "daemon-reload")
        run("systemctl", "restart", "voonie-backend.service")
        raise
    print(json.dumps({"status": "ready", "rollback_dir": str(backup),
        "files": {p: hashlib.sha256((BASE / p).read_bytes()).hexdigest() for p in FILES}}))


if __name__ == "__main__":
    main()
