"""Verify a downloaded archive without extracting configuration or diary text."""
import json
from contextlib import closing
from pathlib import Path
import sqlite3
import sys
import tarfile
import tempfile


def verify(archive):
    archive = Path(archive)
    with tarfile.open(archive, "r:gz") as bundle:
        metadata = json.load(bundle.extractfile("metadata.json"))
        members = {member.name for member in bundle.getmembers() if member.isfile()}
        expected = set(metadata["required_media"]) - set(metadata["preexisting_missing_media"])
        if any("backend/temp_media/" + name not in members for name in expected):
            raise RuntimeError("Archive is missing promised media")
        with tempfile.TemporaryDirectory(dir=archive.parent) as work:
            database = Path(work) / "restore-check.db"
            database.write_bytes(bundle.extractfile("backend/voonie.db").read())
            with closing(sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)) as db:
                if db.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                    raise RuntimeError("Downloaded SQLite restore check failed")
    return {"database_integrity": "ok", "media_complete": metadata["media_complete"],
        "preexisting_missing_media": len(metadata["preexisting_missing_media"]), "created_at": metadata["created_at"]}


if __name__ == "__main__":
    print(json.dumps(verify(sys.argv[1])))
