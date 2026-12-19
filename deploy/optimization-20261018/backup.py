"""Create an application-consistent SQLite snapshot and a private backup archive."""
import datetime
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import tarfile
import tempfile

BASE = Path("/opt/sites/vonnie.xyz")
DEST = Path("/var/backups/voling")


def referenced_media(db):
    names = set()
    def json_media(value):
        if isinstance(value, dict):
            for key, item in value.items():
                if key in {"image_url", "composite_comic_url"} and isinstance(item, str) and "/media/" in item:
                    names.add(Path(item.split("?", 1)[0].replace('\\', '/')).name)
                elif isinstance(item, (dict, list)):
                    json_media(item)
        elif isinstance(value, list):
            for item in value:
                json_media(item)
    media_columns = {"media_key", "image_key", "reference_image_key", "composite_key", "cover_key", "audio_key", "attachment_key", "panel_keys_json"}
    for (table,) in db.execute("SELECT name FROM sqlite_master WHERE type='table'"):
        quoted = '"' + table.replace('"', '""') + '"'
        columns = [row[1] for row in db.execute("PRAGMA table_info(" + quoted + ")")]
        for row in db.execute("SELECT * FROM " + quoted):
            for column, value in zip(columns, row):
                if not isinstance(value, str):
                    continue
                if column in media_columns and value:
                    values = json.loads(value) if column == "panel_keys_json" else [value]
                    names.update(Path(key.replace('\\', '/')).name for key in values if key)
                if column in {"result_json", "character_snapshot_json"}:
                    json_media(json.loads(value))
    return names


def main():
    os.umask(0o077)
    DEST.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="voling-backup-", dir=DEST) as work:
        work = Path(work)
        with sqlite3.connect(f"file:{BASE}/backend/voonie.db?mode=ro", uri=True) as source:
            initial_required = referenced_media(source)
        preexisting_missing = {name for name in initial_required if not (BASE / "backend/temp_media" / name).is_file()}
        media = work / "temp_media"
        media.mkdir()
        # Capture existing files first so a later regeneration/deletion cannot
        # remove an image needed by the database snapshot. Never follow symlinks.
        for path in (BASE / "backend/temp_media").iterdir():
            if path.is_file() and not path.is_symlink():
                try:
                    shutil.copy2(path, media / path.name)
                except FileNotFoundError:
                    pass
        with sqlite3.connect(f"file:{BASE}/backend/voonie.db?mode=ro", uri=True) as source:
            with sqlite3.connect(work / "voonie.db") as target:
                source.backup(target)
                if target.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                    raise RuntimeError("SQLite snapshot integrity failed")
                required = referenced_media(target)
        for name in required:
            if name in {".", "..", ""}:
                raise RuntimeError("Invalid media reference")
            if not (media / name).is_file():
                source = BASE / "backend/temp_media" / name
                if source.is_symlink():
                    raise RuntimeError("Refusing symlink media")
                try:
                    shutil.copy2(source, media / name)
                except FileNotFoundError:
                    if name not in preexisting_missing:
                        raise
        missing = [name for name in required if not (media / name).is_file()]
        if set(missing) - preexisting_missing:
            raise RuntimeError(f"Snapshot has {len(missing)} missing media files; previous backup retained")
        (work / "metadata.json").write_text(json.dumps({
            "created_at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "database_integrity": "ok", "referenced_media_files": len(required), "format": 1,
            "media_complete": not missing, "preexisting_missing_media": sorted(missing),
            "required_media": sorted(required),
        }))
        archive = work / "latest.tar.gz"
        with tarfile.open(archive, "w:gz", compresslevel=1) as bundle:
            bundle.add(work / "voonie.db", arcname="backend/voonie.db")
            bundle.add(work / "metadata.json", arcname="metadata.json")
            bundle.add(media, arcname="backend/temp_media")
            for relative in ("backend/.env", "backend/alembic", "backend/alembic.ini"):
                bundle.add(BASE / relative, arcname=relative)
            for folder in (Path("/etc/systemd/system/voonie-backend.service.d"), Path("/etc/sysctl.d/90-voling-memory.conf")):
                if folder.exists():
                    bundle.add(folder, arcname="configuration/" + folder.name)
            bundle.add("/etc/systemd/system/voonie-backend.service", arcname="configuration/voonie-backend.service")
        with archive.open("rb") as source:
            digest = hashlib.file_digest(source, "sha256").hexdigest()
        checksum = work / "latest.sha256"
        checksum.write_text(digest + "  latest.tar.gz\n")
        # Keep a complete previous generation. Existing deployment backups are untouched.
        latest = DEST / "latest.tar.gz"
        if latest.exists():
            os.replace(latest, DEST / "previous.tar.gz")
            if (DEST / "latest.sha256").exists():
                os.replace(DEST / "latest.sha256", DEST / "previous.sha256")
        os.replace(archive, latest)
        os.replace(checksum, DEST / "latest.sha256")
        print(json.dumps({"status": "partial_media" if missing else "ok", "preexisting_missing_media": len(missing), "bytes": latest.stat().st_size, "sha256": digest}))


if __name__ == "__main__":
    main()
