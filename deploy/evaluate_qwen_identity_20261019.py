"""Four anonymous Qwen calls; no production setting changes or paid retries."""
import asyncio
import io
import json
import os
from pathlib import Path
import sys
import time

from PIL import Image

from voonie.backend.app.models.schemas import CharacterConfig, ComicPanel
from voonie.backend.app.services.prompt_builder import build_panel_prompt

SEED = 17423
STYLE = "温柔水彩插画，细腻纸张纹理。横幅4:3，头部及关键动作完整入镜，留足边距。"
CHARACTER = CharacterConfig(
    appearance_prompt=("an adult woman with long wavy dark brown hair, amber eyes, "
                       "a cream knit dress, small round amber earrings and a burgundy hair ribbon"),
    style_preset="warm_watercolor",
)


def cases():
    portrait = (
        "请绘制一张独立人物设定图，纯白背景，只出现一个人，正面站立，双手自然垂下，"
        "画面从头部到膝盖。人物为：" + CHARACTER.appearance_prompt + "。"
        "无家具、窗户、植物、轨道、街道或任何场景和道具，无文字、水印。" + STYLE
    )
    office = ComicPanel(
        panel_id=1, shot_type="wide_angle",
        scene_desc="白天的办公区，办公桌上有显示代码的电脑屏幕和键盘，窗外普通楼群，室内无花盆。",
        character_action="主角从电脑桌前起身，右手握透明水杯，左手扶椅背，脸上露出恍然大悟的笑意。",
    )
    dinner = ComicPanel(
        panel_id=2, shot_type="wide_angle",
        scene_desc="深秋傍晚的户外小吃摊，金黄色灯光、摊车、蒸汽和模糊街道背景，没有室内窗户、桌椅或植物。",
        character_action="主角站在摊车前，双手捧着冒热气的外卖饭盒，头微低，轻闭眼睛，表情放松。",
    )
    return [
        ("identity", portrait, False),
        ("office_with_identity", build_panel_prompt(office, CHARACTER, STYLE, use_ref=True, scene_first=True), True),
        ("dinner_with_identity", build_panel_prompt(dinner, CHARACTER, STYLE, use_ref=True, scene_first=True), True),
        ("dinner_text_only", build_panel_prompt(dinner, CHARACTER, STYLE, use_ref=False, scene_first=True), False),
    ]


async def evaluate(root: Path, generate):
    root.mkdir(mode=0o700, exist_ok=False)
    planned = cases()
    (root / "anonymous-prompts.json").write_text(
        json.dumps(planned, ensure_ascii=False, indent=2), encoding="utf-8")
    results = []
    identity = None
    reserved_cents = 0
    for label, prompt, use_identity in planned:
        if len(results) >= 4 or reserved_cents + 10 > 50:
            raise RuntimeError("Evaluation budget exceeded")
        if use_identity and identity is None:
            raise RuntimeError("Missing isolated identity")
        # Reserve before sending, including transport failures with unknown billing.
        reserved_cents += 10
        with (root / (label + ".reserved.json")).open("x", encoding="utf-8") as output:
            json.dump({"reserved_cents": reserved_cents, "max_cents": 50,
                       "requests_reserved": len(results) + 1, "max_requests": 4}, output)
            output.flush()
            os.fsync(output.fileno())
        row = {"case": label, "reference": use_identity, "prompt_chars": len(prompt),
               "model": "qwen-image-2.1-turbo", "reserved_cents": 10}
        start = time.perf_counter()
        try:
            data = await generate(prompt, ref_image=identity if use_identity else None, seed=SEED)
            with Image.open(io.BytesIO(data)) as image:
                image.verify()
                row["size"] = list(image.size)
            (root / (label + ".png")).write_bytes(data)
            if label == "identity":
                identity = data
            row.update(ok=True, output_bytes=len(data))
        except Exception as error:
            row.update(ok=False, error_class=type(error).__name__)
        row["total_s"] = round(time.perf_counter() - start, 3)
        results.append(row)
        (root / "results.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
        print(json.dumps(row), flush=True)
        if not row["ok"]:
            break
    return results


def main():
    from voonie.backend.app.core.config import Settings
    from voonie.backend.app.providers.dashscope_image import DashScopeImageProvider

    os.umask(0o077)
    root = Path(sys.argv[1]).resolve()
    if root.parent != Path("/opt/sites/vonnie.xyz/backups") or not root.name.startswith("qwen-identity-eval-"):
        raise ValueError("Unexpected evaluation output directory")
    settings = Settings(IMAGE_PROVIDER="dashscope", DASHSCOPE_IMAGE_WORKSPACE_ID="ws-jmijol8a5e32k54w")
    provider = DashScopeImageProvider(settings)
    results = asyncio.run(evaluate(root, provider.generate))
    if len(results) != 4 or not all(row["ok"] for row in results):
        raise SystemExit(1)


if __name__ == "__main__":
    main()
