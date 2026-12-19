"""Isolated candidate pipeline evaluation: four anonymous calls, CNY 0.50 cap."""
import asyncio
import hashlib
import json
import os
from pathlib import Path
import sys
import time

from voonie.backend.app.models.schemas import CharacterConfig, ComicPanel
from voonie.backend.app.services.image_gen_service import ImageGenService
from voonie.backend.app.services.storage_service import StorageService

STYLE = "温柔水彩插画，细腻纸张纹理，横幅4:3，头部及关键动作完整入镜。"
CHARACTER = CharacterConfig(
    appearance_prompt="an adult woman with long wavy dark brown hair, a cream knit dress, amber earrings and a burgundy hair ribbon",
    style_preset="warm_watercolor",
)
PANELS = [
    ComicPanel(panel_id=1, shot_type="wide_angle", scene_desc="白天办公区，桌上电脑显示代码，键盘、办公椅和水杯，无花盆。",
               character_action="主角站在桌前，右手握透明水杯，左手扶椅背，神情恍然。"),
    ComicPanel(panel_id=2, shot_type="wide_angle", scene_desc="深秋傍晚户外小吃摊，摊车、暖黄灯、蒸汽、街道，没有室内窗户和植物。",
               character_action="主角站在摊车前，双手捧着热气腾腾的外卖饭盒，低头闭眼，神情放松。"),
]


class BudgetedProvider:
    scene_prompt_required = True

    def __init__(self, root, delegate):
        self.root, self.delegate = root, delegate
        self.calls = []

    async def generate(self, prompt, *, ref_image, seed, ref_images=None):
        if len(self.calls) >= 4:
            raise RuntimeError("Four-call budget exhausted")
        number = len(self.calls) + 1
        row = {"call": number, "reserved_cents": 10,
               "reference_sha256": hashlib.sha256(ref_image).hexdigest() if ref_image else None,
               "prompt_chars": len(prompt)}
        with (self.root / f"call-{number}.reserved.json").open("x", encoding="utf-8") as output:
            json.dump({**row, "total_reserved_cents": number * 10, "max_cents": 50}, output)
            output.flush()
            os.fsync(output.fileno())
        self.calls.append(row)
        (self.root / f"call-{number}.anonymous-prompt.txt").write_text(prompt, encoding="utf-8")
        started = time.perf_counter()
        try:
            result = await self.delegate.generate(prompt, ref_image=ref_image, seed=seed, ref_images=ref_images)
        except Exception as error:
            # Suppress service-level moderation retry during the bounded evaluation.
            row.update(ok=False, error_class=type(error).__name__)
            raise RuntimeError("Evaluation provider failed; no automatic retry") from None
        else:
            row.update(ok=True, total_s=round(time.perf_counter() - started, 3))
            return result
        finally:
            (self.root / "calls.json").write_text(json.dumps(self.calls, indent=2), encoding="utf-8")


def evaluate(root, settings, delegate):
    root.mkdir(mode=0o700, exist_ok=False)
    storage = StorageService(settings)
    provider = BudgetedProvider(root, delegate)
    service = ImageGenService(provider=provider, app_settings=settings, storage=storage)
    source = {"character_seed": 17423, "character_id": "anonymous-character", "character_version": 1}
    summary = {"model": "qwen-image-2.1-turbo", "anonymous_only": True}

    async def stage(warm):
        started = time.perf_counter()
        identity = await service.independent_identity("anonymous-owner", CHARACTER, None, STYLE, source)
        summary["warm_identity_s" if warm else "cold_identity_s"] = round(time.perf_counter() - started, 3)
        if not warm:
            (root / "identity.jpg").write_bytes(identity)
        started = time.perf_counter()
        selected = [PANELS[1]] if warm else PANELS
        outputs = await asyncio.gather(*[
            service.generate_panel_image(panel, CHARACTER, STYLE, ref_image=identity, seed=17423)
            for panel in selected
        ])
        summary["warm_render_s" if warm else "cold_render_s"] = round(time.perf_counter() - started, 3)
        for panel, (path, _) in zip(selected, outputs):
            (root / (("warm-" if warm else "cold-") + str(panel.panel_id) + ".png")).write_bytes(path.read_bytes())

    try:
        asyncio.run(stage(False))
        assert len(provider.calls) == 3
        # Model the production runner's next, independent event loop.
        asyncio.run(stage(True))
        assert len(provider.calls) == 4
        assert len({row["reference_sha256"] for row in provider.calls[1:]}) == 1
        summary.update(ok=True, requests=4, reserved_cents=40)
    except Exception as error:
        summary.update(ok=False, error_class=type(error).__name__, requests=len(provider.calls),
                       reserved_cents=10 * len(provider.calls))
    finally:
        service.identity_cache.clear_owner("anonymous-owner")
        (root / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    return summary


def main():
    from voonie.backend.app.core.config import Settings
    from voonie.backend.app.providers.dashscope_image import DashScopeImageProvider

    os.umask(0o077)
    root = Path(sys.argv[1]).resolve()
    if root.parent != Path("/opt/sites/vonnie.xyz/backups") or not root.name.startswith("qwen-cached-flow-"):
        raise ValueError("Unexpected evaluation directory")
    settings = Settings(_env_file="/opt/sites/vonnie.xyz/backend/.env", IMAGE_PROVIDER="dashscope",
                        DASHSCOPE_IDENTITY_ENABLED=True, DASHSCOPE_IMAGE_WORKSPACE_ID="ws-jmijol8a5e32k54w",
                        BASE_DIR=root, TEMP_MEDIA_DIR=root / "media")
    summary = evaluate(root, settings, DashScopeImageProvider(settings))
    print(json.dumps(summary), flush=True)
    if not summary["ok"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
