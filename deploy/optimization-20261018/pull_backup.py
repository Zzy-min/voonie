"""Headless Windows scheduled backup pull, with bounded child processes and logs."""
import datetime
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

from verify_backup import verify

ROOT = Path("C:/Users/Lenovo/VolingBackups")


def record(value, success=False):
    text = json.dumps(value, indent=2)
    (ROOT / "last-run.json").write_text(text, encoding="utf-8")
    if success:
        (ROOT / "last-success.json").write_text(text, encoding="utf-8")


def main():
    now = datetime.datetime.now().astimezone()
    destination = ROOT / now.strftime("%Y%m%d-%H%M%S-%f")
    destination.mkdir()
    record({"status": "running", "startedAt": now.isoformat(), "path": str(destination)})
    try:
        scp = Path(os.environ["WINDIR"]) / "System32/OpenSSH/scp.exe"
        for name in ("latest.tar.gz", "latest.sha256"):
            result = subprocess.run([str(scp), "-q", "-F", "C:/Users/Lenovo/.ssh/config",
                "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=15",
                "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=2",
                "xiangqi-vps:/var/backups/voling/" + name, str(destination / name)],
                stdin=subprocess.DEVNULL, capture_output=True, text=True,
                creationflags=subprocess.CREATE_NO_WINDOW, timeout=600)
            if result.returncode:
                raise RuntimeError(f"SCP {name} failed ({result.returncode}): {result.stderr[-500:]}")
        expected = (destination / "latest.sha256").read_text().split()[0].lower()
        with (destination / "latest.tar.gz").open("rb") as source:
            digest = hashlib.file_digest(source, "sha256").hexdigest()
        if digest != expected:
            raise RuntimeError("Backup checksum mismatch")
        details = verify(destination / "latest.tar.gz")
        record({"status": "verified" if details["media_complete"] else "verified_with_preexisting_missing_media",
            "checkedAt": datetime.datetime.now().astimezone().isoformat(), "path": str(destination),
            "sha256": digest, "verification": details}, success=True)
        return 0
    except Exception as error:
        record({"status": "failed", "checkedAt": datetime.datetime.now().astimezone().isoformat(),
            "path": str(destination), "error": str(error)})
        return 1


if __name__ == "__main__":
    sys.exit(main())
