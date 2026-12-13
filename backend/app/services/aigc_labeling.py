import json
import uuid
from pathlib import Path
from typing import IO, Any
from PIL import Image, ImageDraw, ImageFont, PngImagePlugin

_FONT_CANDIDATES = (
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\simhei.ttf",
    r"C:\Windows\Fonts\simsun.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
    "/System/Library/Fonts/PingFang.ttc",
)


def build_aigc_metadata(
    content_id: str | None = None,
    producer: str = "Voling",
    label: str = "1",
) -> dict[str, str]:
    """Build GB 45438-2025 compliant AIGC implicit metadata dictionary."""
    produce_id = content_id or uuid.uuid4().hex
    return {
        "Label": label,
        "ContentProducer": producer,
        "ProduceID": produce_id,
        "ReservedCode1": "",
        "ContentPropagator": producer,
        "PropagateID": produce_id,
        "ReservedCode2": "",
    }


def _load_badge_font(size: int) -> tuple[ImageFont.FreeTypeFont | ImageFont.ImageFont, str]:
    for candidate in _FONT_CANDIDATES:
        if Path(candidate).exists():
            try:
                return ImageFont.truetype(candidate, size=size), "AI 生成"
            except OSError:
                continue
    return ImageFont.load_default(), "AI Generated"


def apply_explicit_watermark(image: Image.Image, text: str | None = None) -> Image.Image:
    """Composite a subtle high-contrast AIGC corner badge onto the bottom-right corner."""
    base = image.convert("RGBA")
    overlay = Image.new("RGBA", base.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)

    font_size = max(14, min(26, base.width // 42))
    font, default_text = _load_badge_font(font_size)
    label_text = text if text and default_text == "AI 生成" else (text if text and text.isascii() else default_text)

    bbox = draw.textbbox((0, 0), label_text, font=font)
    text_w = bbox[2] - bbox[0]
    text_h = bbox[3] - bbox[1]
    pad_x = max(8, font_size // 2)
    pad_y = max(5, font_size // 3)
    margin = max(12, base.width // 64)

    box_w = text_w + pad_x * 2
    box_h = text_h + pad_y * 2
    x1 = max(0, base.width - box_w - margin)
    y1 = max(0, base.height - box_h - margin)
    x2 = min(base.width, x1 + box_w)
    y2 = min(base.height, y1 + box_h)

    draw.rounded_rectangle(
        [x1, y1, x2, y2],
        radius=max(6, box_h // 3),
        fill=(24, 20, 18, 165),
        outline=(255, 250, 240, 140),
        width=1,
    )
    draw.text(
        (x1 + pad_x - bbox[0], y1 + pad_y - bbox[1]),
        label_text,
        fill=(255, 250, 240, 240),
        font=font,
    )
    composited = Image.alpha_composite(base, overlay)
    return composited if image.mode == "RGBA" else composited.convert(image.mode)


def save_labeled_png(
    image: Image.Image,
    target: Path | IO[bytes],
    *,
    content_id: str | None = None,
    producer: str = "Voling",
    add_watermark: bool = True,
    optimize: bool = True,
) -> dict[str, str]:
    """Save PNG with both explicit corner watermark and implicit AIGC tEXt metadata."""
    metadata = build_aigc_metadata(content_id=content_id, producer=producer)
    labeled = apply_explicit_watermark(image) if add_watermark else image
    pnginfo = PngImagePlugin.PngInfo()
    pnginfo.add_text("AIGC", json.dumps(metadata, ensure_ascii=False, separators=(",", ":")))
    labeled.save(target, format="PNG", pnginfo=pnginfo, optimize=optimize)
    return metadata
