"""Expression guidance stays subordinate to the diary and explicit actions."""

import pytest

from voonie.backend.app.models.schemas import CharacterConfig, ComicPanel
from voonie.backend.app.services.prompt_builder import build_panel_prompt


@pytest.mark.parametrize("use_ref", [False, True])
def test_calm_human_scene_requests_relaxed_expression_without_forcing_a_smile(use_ref):
    panel = ComicPanel(
        panel_id=1,
        scene_desc="坐在公交车后排",
        character_action="侧身看窗外",
        emotion_label="平静",
    )
    prompt = build_panel_prompt(
        panel, CharacterConfig(), "watercolor", use_ref=use_ref, scene_first=True
    )
    assert "眉眼、眼睑、嘴角和面部肌肉保持自然放松" in prompt
    assert "这不等于必须微笑" in prompt
    assert "侧身看窗外" in prompt
    assert "不添加原文未表达的情绪" in prompt


@pytest.mark.parametrize(
    "action", ["眉头微蹙，显得疲惫", "低头闭眼，嘴角下垂", "抬头开心地笑"]
)
def test_explicit_expression_and_gaze_keep_priority(action):
    panel = ComicPanel(panel_id=1, scene_desc="家中的沙发", character_action=action)
    prompt = build_panel_prompt(
        panel, CharacterConfig(), "watercolor", use_ref=True, scene_first=True
    )
    assert f"必须表现的新动作：{action}" in prompt
    assert "若本张动作明确指定表情、视线或闭眼，以该要求为准" in prompt


def test_animal_scene_does_not_receive_human_facial_muscle_instructions():
    panel = ComicPanel(panel_id=1, scene_desc="窗台", character_action="橘猫低头舔爪子")
    animal = CharacterConfig(visual_identity="animal", appearance_prompt="orange cat")
    prompt = build_panel_prompt(
        panel, animal, "watercolor", use_ref=True, scene_first=True
    )
    assert "眉眼、眼睑、嘴角和面部肌肉" not in prompt
    assert "橘猫低头舔爪子" in prompt
