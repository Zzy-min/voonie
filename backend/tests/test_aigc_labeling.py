import io
import json
from PIL import Image
from voonie.backend.app.models.schemas import ComicPanel, EmotionSummary, Storyboard
from voonie.backend.app.services.aigc_labeling import build_aigc_metadata, save_labeled_png
from voonie.backend.app.services.comic_composer import ComicComposer
from voonie.backend.app.services.image_gen_service import ImageGenService
from voonie.backend.app.services.storage_service import StorageService


def test_save_labeled_png_embeds_explicit_watermark_and_aigc_chunk():
    src = Image.new("RGB", (800, 600), (245, 240, 232))
    buf = io.BytesIO()
    meta = save_labeled_png(src, buf, content_id="unit-test-001")
    assert meta["Label"] == "1"
    assert meta["ContentProducer"] == "Voling"
    assert meta["ProduceID"] == "unit-test-001"

    buf.seek(0)
    with Image.open(buf) as out:
        assert "AIGC" in out.info
        parsed = json.loads(out.info["AIGC"])
        assert parsed == meta
        # Verify bottom-right corner pixels changed from uniform background due to badge
        corner = out.crop((600, 520, 800, 600)).convert("RGB")
        assert any(px != (245, 240, 232) for px in corner.getdata())


def test_image_gen_fit_without_crop_adds_aigc_labels():
    raw_buf = io.BytesIO()
    Image.new("RGB", (512, 512), (200, 210, 220)).save(raw_buf, format="PNG")
    out_bytes = ImageGenService._fit_without_crop(raw_buf.getvalue(), "4:3")
    with Image.open(io.BytesIO(out_bytes)) as out:
        assert out.size == (1024, 768)
        parsed = json.loads(out.info["AIGC"])
        assert parsed["Label"] == "1"
        assert parsed["ContentProducer"] == "Voling"
        assert len(parsed["ProduceID"]) >= 8


def test_comic_composer_embeds_aigc_labels(tmp_path):
    panel_path = tmp_path / "p1.png"
    Image.new("RGB", (200, 200), (220, 230, 240)).save(panel_path, format="PNG")
    storyboard = Storyboard(
        title="午后散步",
        emotion=EmotionSummary(primary_emotion="happy", emotion_label_zh="开心", mood_score=8, analysis="轻松散步"),
        panels=[ComicPanel(panel_id=1, scene_desc="公园散步", character_action="慢走", narration="微风很轻", sfx="沙沙")],
        companion_note="今天也很棒",
    )
    storage = StorageService()
    storage.base_dir = tmp_path
    composer = ComicComposer(storage=storage)
    out_path = composer.compose_4panel_strip(storyboard, [panel_path], output_id="strip-123")
    with Image.open(out_path) as out:
        parsed = json.loads(out.info["AIGC"])
        assert parsed["Label"] == "1"
        assert parsed["ProduceID"] == "strip-123"
        assert build_aigc_metadata("strip-123")["ContentPropagator"] == "Voling"
