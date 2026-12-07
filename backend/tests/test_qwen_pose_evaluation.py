from voonie.deploy.evaluate_qwen_pose_20261019 import evaluate
from voonie.backend.app.core.config import Settings
from voonie.backend.app.providers.image import MockImageProvider
from voonie.deploy.evaluate_qwen_cached_flow_20261019 import CHARACTER


def test_pose_check_budget_is_three_calls(tmp_path):
    settings = Settings(_env_file=None, DASHSCOPE_IDENTITY_ENABLED=True, BASE_DIR=tmp_path,
                        TEMP_MEDIA_DIR=tmp_path / "media")
    result = evaluate(tmp_path / "evaluation", settings, MockImageProvider())
    assert result["ok"] and result["requests"] == 3 and result["reserved_cents"] == 30


def test_pose_check_stops_on_first_failure(tmp_path):
    class Failed:
        async def generate(self, *args, **kwargs):
            raise TimeoutError("synthetic")
    settings = Settings(_env_file=None, DASHSCOPE_IDENTITY_ENABLED=True, BASE_DIR=tmp_path,
                        TEMP_MEDIA_DIR=tmp_path / "media")
    result = evaluate(tmp_path / "evaluation", settings, Failed())
    assert not result["ok"] and result["requests"] == 1


def test_pose_check_can_use_mixed_anonymous_character_without_reintroducing_context(tmp_path):
    class Capturing(MockImageProvider):
        def __init__(self):
            self.prompts = []

        async def generate(self, prompt, **kwargs):
            self.prompts.append(prompt)
            return await super().generate(prompt, **kwargs)

    settings = Settings(_env_file=None, DASHSCOPE_IDENTITY_ENABLED=True, BASE_DIR=tmp_path,
                        TEMP_MEDIA_DIR=tmp_path / "media")
    original = CHARACTER.appearance_prompt
    character = CHARACTER.model_copy(update={"appearance_prompt": original
                                            + ", 柔和眼神，慵懒优雅气质，窗边侧逆光，柔和自然光"})
    provider = Capturing()
    result = evaluate(tmp_path / "evaluation", settings, provider, character=character)
    assert result["ok"] and len(provider.prompts) == 3
    for prompt in provider.prompts:
        assert "long wavy dark brown hair" in prompt
        assert "cream knit dress" in prompt
        for conflict in ("柔和眼神", "慵懒优雅气质", "窗边侧逆光", "柔和自然光"):
            assert conflict not in prompt
    assert CHARACTER.appearance_prompt == original
