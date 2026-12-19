"""Three-call anonymous head-reference pose check, no production changes."""
import asyncio
import json
import os
from pathlib import Path
import sys

from voonie.deploy.evaluate_qwen_cached_flow_20261019 import BudgetedProvider, CHARACTER, STYLE
from voonie.backend.app.models.schemas import ComicPanel
from voonie.backend.app.services.image_gen_service import ImageGenService
from voonie.backend.app.services.storage_service import StorageService


class PoseBudget(BudgetedProvider):
    async def generate(self, *args, **kwargs):
        if len(self.calls) >= 3:
            raise RuntimeError("Three-call pose budget exhausted")
        return await super().generate(*args, **kwargs)


def evaluate(root, settings, delegate, *, character=CHARACTER):
    root.mkdir(mode=0o700, exist_ok=False)
    provider = PoseBudget(root, delegate)
    service = ImageGenService(provider=provider, app_settings=settings, storage=StorageService(settings))
    panels = [
        ComicPanel(panel_id=1, shot_type="wide_angle",
                   scene_desc="白天办公室，电脑桌与带靠背的椅子，窗外城市。侧面三分之四视角，身体和弯曲的腿完整可见。",
                   character_action="主角确实坐在椅子上，臀部落在椅面、双膝弯曲，身体侧向桌子，一手拿水杯，转头看窗外而非看镜头，眉毛稍抬、嘴角明显微笑。绝对不是站立姿势。"),
        ComicPanel(panel_id=2, shot_type="wide_angle",
                   scene_desc="室外写字楼出口，傍晚金色天空和人行道。侧面宽景，全身与双脚完整可见。",
                   character_action="主角正在迈步走出楼门，一条腿向前迈出、另一条腿在后，手臂自然随步伐摆动，身体不是正面站定。头部稍仰、视线看向天空而非镜头，露出轻松的笑容。"),
    ]
    async def run():
        ref = await service.independent_identity("anonymous-owner", character, None, STYLE,
                                                {"character_seed": 17423, "character_id": "anonymous", "character_version": 1})
        (root / "head-reference.jpg").write_bytes(ref)
        for panel in panels:
            path, _ = await service.generate_panel_image(panel, character, STYLE, ref_image=ref, seed=17423)
            (root / f"pose-{panel.panel_id}.png").write_bytes(path.read_bytes())
    summary = {"anonymous_only": True}
    try:
        asyncio.run(run())
        assert len(provider.calls) == 3
        summary.update(ok=True, requests=3, reserved_cents=30)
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
    if root.parent != Path("/opt/sites/vonnie.xyz/backups") or not root.name.startswith("qwen-pose-check-"):
        raise ValueError("Unexpected evaluation directory")
    settings = Settings(_env_file="/opt/sites/vonnie.xyz/backend/.env", IMAGE_PROVIDER="dashscope",
                        DASHSCOPE_IDENTITY_ENABLED=True, DASHSCOPE_IMAGE_WORKSPACE_ID="ws-jmijol8a5e32k54w",
                        BASE_DIR=root, TEMP_MEDIA_DIR=root / "media")
    result = evaluate(root, settings, DashScopeImageProvider(settings))
    print(json.dumps(result), flush=True)
    if not result["ok"]:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
