from voonie.deploy.evaluate_qwen_cached_flow_20261019 import evaluate
from voonie.backend.app.core.config import Settings
from voonie.backend.app.providers.image import MockImageProvider


def test_isolated_flow_uses_four_calls_with_same_identity_across_loops(tmp_path):
    settings = Settings(_env_file=None, DASHSCOPE_IDENTITY_ENABLED=True, BASE_DIR=tmp_path,
                        TEMP_MEDIA_DIR=tmp_path / "media")
    summary = evaluate(tmp_path / "evaluation", settings, MockImageProvider())
    assert summary["ok"] and summary["requests"] == 4 and summary["reserved_cents"] == 40


def test_failed_call_stops_evaluation_without_retry(tmp_path):
    class Failed:
        async def generate(self, *args, **kwargs):
            raise TimeoutError("synthetic")
    settings = Settings(_env_file=None, DASHSCOPE_IDENTITY_ENABLED=True, BASE_DIR=tmp_path,
                        TEMP_MEDIA_DIR=tmp_path / "media")
    summary = evaluate(tmp_path / "evaluation", settings, Failed())
    assert not summary["ok"] and summary["requests"] == 1
