from datetime import date, datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from zoneinfo import ZoneInfo

from hypothesis import given, settings, strategies as st

from voonie.backend.app.core.config import Settings
from voonie.backend.app.services.memory_service import resolve_past_date, tokens
from voonie.backend.app.services.storage_service import StorageService
from voonie.backend.app.services.weekly_letter_service import compute_companion_growth


@settings(max_examples=120)
@given(
    now=st.datetimes(min_value=datetime(2020, 1, 1), max_value=datetime(2030, 12, 31)),
    month=st.integers(min_value=1, max_value=12),
    day=st.integers(min_value=1, max_value=29),
)
def test_property_resolve_past_date_never_returns_future(now: datetime, month: int, day: int):
    if month == 2 and day > 29:
        return
    now_utc = now.replace(tzinfo=timezone.utc)
    today_cn = now_utc.astimezone(ZoneInfo("Asia/Shanghai")).date()
    resolved = resolve_past_date(now_utc, month, day)
    assert resolved <= today_cn
    assert resolved.month == month
    assert resolved.day == day


@settings(max_examples=120)
@given(
    rel_parts=st.lists(
        st.sampled_from(["..", ".", "sub", "voonie.db", "secret", "a\\b"]),
        min_size=1,
        max_size=5,
    )
)
def test_property_storage_delete_never_escapes_base_dir(rel_parts: list[str]):
    with TemporaryDirectory() as tmp:
        root = Path(tmp)
        base = root / "media"
        base.mkdir()
        outside = root / "voonie.db"
        outside.write_text("keep", encoding="utf-8")

        storage = StorageService(Settings(TEMP_MEDIA_DIR=base))
        candidate = base.joinpath("..", *rel_parts)
        storage.delete(candidate)
        assert outside.exists()


@settings(max_examples=120)
@given(
    dates=st.lists(
        st.dates(min_value=date(2026, 11, 1), max_value=date(2026, 12, 13)),
        max_size=40,
    ),
    moods=st.lists(st.sampled_from(["开心", "平静", "治愈", "焦虑"]), max_size=40),
    total=st.integers(min_value=0, max_value=100),
)
def test_property_companion_growth_invariants(dates: list[date], moods: list[str], total: int):
    growth = compute_companion_growth(dates, moods, total_diaries=total, today=date(2026, 12, 13))
    assert growth["streak_days"] >= 0
    assert growth["total_diaries"] == total
    assert growth["next_milestone"] > 0
    assert growth["stage"] in {"初遇小狗", "陪伴伙伴", "暖心树洞", "时光策展人"}


@settings(max_examples=120)
@given(text=st.text(max_size=200))
def test_property_tokens_deterministic_on_arbitrary_unicode(text: str):
    assert tokens(text) == tokens(text)
