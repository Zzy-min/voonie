import asyncio
import base64
import io
import json

import httpx
from PIL import Image
import pytest

from voonie.backend.app.core.config import Settings
from voonie.backend.app.providers.dashscope_image import DashScopeImageProvider
from voonie.backend.app.providers.image import ArkImageProvider, get_image_provider
from voonie.backend.app.models.schemas import CharacterConfig, ComicPanel
from voonie.backend.app.services.prompt_builder import build_panel_prompt


def config(**kwargs):
    return Settings(_env_file=None, IMAGE_PROVIDER="dashscope", DASHSCOPE_API_KEY="test", **kwargs)


def test_explicit_selection_and_existing_default():
    assert isinstance(get_image_provider(config(ARK_API_KEY="other")), DashScopeImageProvider)
    assert isinstance(get_image_provider(Settings(_env_file=None, IMAGE_PROVIDER="auto", ARK_API_KEY="test")), ArkImageProvider)
    with pytest.raises(ValueError):
        Settings(_env_file=None, IMAGE_PROVIDER="dashscope", DASHSCOPE_API_KEY="")


def test_references_preserved_compressed_and_credentials_not_sent_to_storage():
    source = io.BytesIO()
    Image.new("RGBA", (2048, 1536), (20, 30, 40, 100)).save(source, "PNG")
    seen = []
    def handle(request):
        seen.append(request)
        if request.method == "GET":
            assert "authorization" not in request.headers
            return httpx.Response(200, content=b"image-result")
        assert request.url.host == "test-space.cn-beijing.maas.aliyuncs.com"
        p = json.loads(request.content)
        assert p["parameters"] == {"size": "2048*1536", "n": 1, "prompt_extend": True,
                                   "enable_thinking": True, "watermark": False, "seed": 3}
        content = p["input"]["messages"][0]["content"]
        assert content[-1] == {"text": "anonymous scene"}
        assert len(content) == 3
        for item in content[:-1]:
            im = Image.open(io.BytesIO(base64.b64decode(item["image"].split(",")[1])))
            assert im.format == "JPEG" and im.size == (1024, 768)
            assert not im.getexif()
        return httpx.Response(200, json={"output": {"choices": [{"message": {"content": [
            {"image": "https://result.oss-cn-beijing.aliyuncs.com/anonymous.png"}]}}]}})
    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            provider = DashScopeImageProvider(config(DASHSCOPE_IMAGE_WORKSPACE_ID="test-space"), client)
            assert await provider.generate("anonymous scene", ref_image=source.getvalue(),
                                           ref_images=[source.getvalue()], seed=3) == b"image-result"
    asyncio.run(run())
    assert len(seen) == 2


@pytest.mark.parametrize("failure", ["timeout", "500", "429", "redirect", "foreign_url"])
def test_failure_never_resubmits_or_downloads_untrusted_result(failure):
    calls = []
    def handle(request):
        calls.append(request)
        if failure == "timeout":
            raise httpx.ReadTimeout("test", request=request)
        if failure in {"500", "429"}:
            return httpx.Response(int(failure))
        if failure == "redirect":
            return httpx.Response(307, headers={"Location": "https://other.invalid"})
        return httpx.Response(200, json={"output": {"choices": [{"message": {"content": [
            {"image": "http://127.0.0.1/private"}]}}]}})
    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle), follow_redirects=True) as client:
            with pytest.raises((httpx.HTTPError, ValueError)):
                await DashScopeImageProvider(config(), client).generate("scene", ref_image=None, seed=None)
    asyncio.run(run())
    assert len(calls) == 1


def test_reference_limit_rejects_before_paid_request():
    async def run():
        with pytest.raises(ValueError, match="ten"):
            await DashScopeImageProvider(config()).generate("scene", ref_image=None, seed=None,
                                                          ref_images=[b"ref"] * 11)
    asyncio.run(run())


def test_qwen_prompt_prioritizes_new_scene_and_action_over_reference():
    panel = ComicPanel(panel_id=1, scene_desc="rainy bus stop at night",
                       character_action="standing with a red umbrella", forbidden=["sensitive_location"])
    character = CharacterConfig()
    prompt = build_panel_prompt(panel, character, "watercolor 4:3", use_ref=True, scene_first=True)
    assert prompt.index(panel.scene_desc) < prompt.index("short brown hair")
    assert prompt.index(panel.character_action) < prompt.index("short brown hair")
    assert "round glasses" in prompt and "oversized yellow hoodie" in prompt
    assert "不能复制参考图的背景" in prompt
    assert "不锁定姿势、表情、视线或镜头" in prompt
    assert "STRICT CHARACTER REFERENCE" not in prompt
    legacy = build_panel_prompt(panel, character, "watercolor 4:3", use_ref=True)
    assert legacy.startswith("【STRICT CHARACTER REFERENCE】")
    abstract = build_panel_prompt(panel, character, "watercolor", use_ref=True,
                                  scene_first=True, abstract=True)
    assert panel.scene_desc not in abstract and panel.character_action not in abstract
    assert "sensitive_location" not in abstract


def test_qwen_animal_prompt_does_not_introduce_human_protagonist():
    panel = ComicPanel(panel_id=1, scene_desc="forest", character_action="walking")
    prompt = build_panel_prompt(panel, CharacterConfig(visual_identity="animal", appearance_prompt="a cat"),
                                "watercolor", scene_first=True)
    assert "主角必须是所述动物" in prompt
    assert "主角为正常人类" not in prompt
