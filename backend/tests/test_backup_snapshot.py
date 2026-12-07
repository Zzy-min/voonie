import runpy
import sqlite3
from pathlib import Path


def test_backup_media_references_exclude_diary_prose_and_include_uploads():
    snapshot = runpy.run_path(str(Path(__file__).resolve().parents[2] / "deploy/optimization-20261018/backup.py"))
    with sqlite3.connect(":memory:") as db:
        db.execute("CREATE TABLE items (redacted_text TEXT, audio_key TEXT, attachment_key TEXT, panel_keys_json TEXT, result_json TEXT)")
        db.execute("INSERT INTO items VALUES (?, ?, ?, ?, ?)", (
            "今天调试了 /media/example.png 这个路径", "/live/voice.wav", "/live/feedback.png",
            '["/live/panel.png"]', '{"panels":[{"image_url":"https://example.test/media/result.png"}],"raw_transcript":"/media/not-a-file.png"}',
        ))
        assert snapshot["referenced_media"](db) == {"voice.wav", "feedback.png", "panel.png", "result.png"}
