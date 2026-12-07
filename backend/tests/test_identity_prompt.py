import copy
import hashlib
import json

import pytest

from voonie.backend.app.models.schemas import CharacterConfig, ComicPanel
from voonie.backend.app.services.identity_portrait_cache import identity_spec
from voonie.backend.app.services.identity_prompt import project_identity
from voonie.backend.app.services.prompt_builder import build_panel_prompt, character_snapshot


MIXED = (
    "写实人像，年轻女生，精致五官，柔和眼神，慵懒优雅气质，微卷长发，"
    "简约修身长裙，柔和自然光，窗边侧逆光，浅景深，电影质感，细腻皮肤质感，"
    "构图干净，高清8k，色彩柔和，无过度暴露，高级氛围感"
)


def test_mixed_character_keeps_identity_but_separates_rendering_and_transient_constraints():
    projected = project_identity(MIXED, {})
    for text in ("年轻女生", "精致五官", "微卷长发", "简约修身长裙", "无过度暴露"):
        assert text in projected.appearance
    assert "写实人像" in projected.rendering and "电影质感" in projected.rendering
    for text in ("柔和眼神", "慵懒", "窗边", "自然光", "侧逆光", "浅景深"):
        assert text not in projected.appearance
    assert "窗边" not in projected.rendering


@pytest.mark.parametrize(("raw", "kept", "removed"), [
    ("young woman with long curly hair standing beside a window", "long curly hair", "standing"),
    ("smiling woman with blue eyes, soft lighting", "blue eyes", "lighting"),
    ("长发女性坐在窗边", "长发女性", "窗边"),
    ("微笑的年轻女性，圆眼镜", "年轻女性", "微笑"),
    ("orange-and-white cat, sitting by the window", "orange-and-white cat", "window"),
    ("short hair and a gentle gaze", "short hair", "gaze"),
    ("green eyes, no glasses, no smiling", "no glasses", "smiling"),
    ("无雀斑，不要微笑", "无雀斑", "微笑"),
    ("blue standing collar, red running shoes, looking glass pendant, sitting on a bench",
     "red running shoes", "bench"),
    ("sitting orange cat, green eyes", "orange cat", "sitting"),
    ("woman standing in a park wearing a blue dress", "blue dress", "park"),
    ("女生坐在窗边穿着蓝色长裙", "蓝色长裙", "窗边"),
    ("站在窗边的黑猫", "黑猫", "窗边"),
    ("坐姿的橘猫", "橘猫", "坐姿"),
    ("cat sitting by the window with blue eyes", "blue eyes", "window"),
])
def test_projection_preserves_identity_in_common_mixed_fragments(raw, kept, removed):
    result = project_identity(raw, {}).appearance
    assert kept in result and removed not in result


def test_bible_is_projected_without_mutating_original_and_unknown_traits_survive():
    bible = {"hair": "black hair, looking at camera", "features": "绿眼睛，柔和眼神",
             "outfit": "蓝色长裙", "accessories": "moon-shaped enamel brooch"}
    before = copy.deepcopy(bible)
    result = project_identity("银色挑染，异色瞳", bible)
    assert result.traits == {"hair": "black hair", "features": "绿眼睛",
                             "outfit": "蓝色长裙", "accessories": "moon-shaped enamel brooch"}
    assert result.appearance == "银色挑染; 异色瞳"
    assert bible == before


def test_all_transient_description_does_not_fall_back_to_raw():
    result = project_identity("窗边，坐姿，柔和眼神", {"features": "looking at camera"})
    assert result.appearance == "" and result.traits == {}


@pytest.mark.parametrize("description", [
    "a cat with happy-face markings", "橘猫，微笑纹身，白色爪子", "阳光男孩，黑发",
    "a woman wearing a standing-collar coat", "a man with a walking stick",
    "a woman wearing a red running jacket",
])
def test_expression_words_in_permanent_features_are_not_deleted(description):
    projected = project_identity(description, {}).appearance
    for fragment in description.replace("，", ",").replace(" wearing", ",wearing").split(","):
        assert fragment.strip() in projected


def test_both_identity_and_panel_paths_use_projection_and_leave_saved_character_unchanged():
    character = CharacterConfig(appearance_prompt=MIXED)
    bible = {"features": "绿眼睛，温柔眼神", "hair": "长发，站在窗边"}
    before = character_snapshot(character, bible)
    _, portrait = identity_spec(character, bible, 1, "watercolor", "model")
    panel = ComicPanel(panel_id=1, scene_desc="夜间公交站", character_action="侧身坐下，低头闭眼")
    prompt = build_panel_prompt(panel, character, "watercolor", bible, use_ref=True, scene_first=True)
    for output in (portrait, prompt):
        for identity in ("年轻女生", "精致五官", "微卷长发", "简约修身长裙", "绿眼睛"):
            assert identity in output
        for transient in ("窗边", "侧逆光", "温柔眼神", "柔和眼神", "慵懒"):
            assert transient not in output
    assert "侧身坐下，低头闭眼" in prompt
    assert character_snapshot(character, bible) == before


def test_seedream_path_still_uses_exact_saved_appearance_and_bible():
    character = CharacterConfig(appearance_prompt=MIXED)
    panel = ComicPanel(panel_id=1, scene_desc="night", character_action="walking")
    bible = {"features": "soft gaze, green eyes"}
    prompt = build_panel_prompt(panel, character, "watercolor", bible, use_ref=True)
    assert MIXED in prompt and bible["features"] in prompt
    assert prompt.startswith("【STRICT CHARACTER REFERENCE】")


def test_animal_identity_does_not_inherit_default_human_traits():
    character = CharacterConfig(visual_identity="animal", appearance_prompt="orange cat, sitting by window")
    _, portrait = identity_spec(character, None, 1, "watercolor", "model")
    assert "orange cat" in portrait and "young adult" not in portrait
    assert "natural human anatomy" not in portrait and "window" not in portrait


def test_abstract_retry_does_not_restore_original_scene_or_action():
    character = CharacterConfig(appearance_prompt=MIXED)
    panel = ComicPanel(panel_id=1, scene_desc="sensitive real office",
                       character_action="climbing private tower", forbidden=["private sign"])
    prompt = build_panel_prompt(panel, character, "watercolor", scene_first=True, abstract=True)
    for text in (panel.scene_desc, panel.character_action, "private sign", "窗边侧逆光"):
        assert text not in prompt


def test_schema_changes_cache_key_even_when_projected_appearance_is_identical():
    character = CharacterConfig(appearance_prompt=MIXED)
    actual, _ = identity_spec(character, None, 1, "watercolor", "model")
    old_material = {"schema": 2, "character": character_snapshot(character), "seed": 1,
                    "style": "watercolor", "model": "model", "version": None}
    old = hashlib.sha256(json.dumps(old_material, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    assert actual != old
    # Raw changes still invalidate the key even if the removed context differs.
    changed = character.model_copy(update={"appearance_prompt": MIXED.replace("窗边侧逆光", "窗前逆光")})
    assert identity_spec(changed, None, 1, "watercolor", "model")[0] != actual
