import asyncio

from voonie.backend.app.services.transcript_polisher import TranscriptPolisher


class Provider:
    def __init__(self, text=None, error=False):
        self.text, self.error = text, error

    async def complete_json(self, system, user):
        if self.error:
            raise RuntimeError("provider unavailable")
        return {"text": self.text}


def polish(source, provider=None):
    return asyncio.run(TranscriptPolisher(provider=provider).polish(source))


def test_offline_formatting_preserves_words_and_returns_original():
    result = polish("  今天散步,看到晚霞。  ")
    assert result.original_text == "  今天散步,看到晚霞。  "
    assert result.text == "今天散步，看到晚霞。"
    assert result.mode == "basic"


def test_semantic_correction_is_a_proposal_with_change_record():
    result = polish("今天去了公圆。", Provider("今天去了公园。"))
    assert result.text == "今天去了公园。"
    assert result.requires_confirmation
    assert result.changes[0].before == "圆"
    assert result.changes[0].after == "园"


def test_numbers_negation_and_major_rewrites_are_not_silently_changed():
    for source, candidate in [("今天花了15元。", "今天花了50元。"),
                              ("今天花了1.5元。", "今天花了15元。"),
                              ("下午1:30出门。", "下午13:00出门。"),
                              ("日期2026-10-18。", "日期2026-10-19。"),
                              ("今天没有去学校。", "今天去了学校。"),
                              ("今天去了公园。", "昨天和朋友去海边度假，非常高兴。")]:
        result = polish(source, Provider(candidate))
        assert result.text == source
        assert result.mode == "fallback"
        assert result.warnings


def test_provider_failure_keeps_original_and_exposes_retryable_failure():
    result = polish("今天散步。", Provider(error=True))
    assert result.text == result.original_text == "今天散步。"
    assert result.mode == "fallback"


def test_maximum_repeated_input_does_not_need_quadratic_matching():
    result = polish("哈" * 20000)
    assert result.changes == []
    assert len(result.text) == 20000
