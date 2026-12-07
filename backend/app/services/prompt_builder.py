from __future__ import annotations

from typing import Any

from voonie.backend.app.models.schemas import CharacterConfig, ComicPanel
from voonie.backend.app.services.identity_prompt import project_identity


DEFAULT_BIBLE = {
    "age_range": "young adult",
    "hair": "follow the main protagonist description exactly",
    "outfit": "follow the main protagonist description exactly",
    "body": "natural human anatomy with tasteful illustrated proportions",
    "features": "follow the main protagonist description exactly",
    "accessories": "follow the main protagonist description exactly",
    "companion_dog": (
        "a cute cheerful fluffy orange-and-white puppy named Voonie "
        "(corgi-shiba hybrid, soft fluffy ears, round sparkling eyes, joyful smile, wagging tail)"
    ),
    "locked": ["human identity", "gender presentation", "age", "face", "hairstyle", "main outfit", "accessories"],
}


def character_snapshot(character: CharacterConfig, bible: dict[str, Any] | None = None) -> dict[str, Any]:
    card = {**DEFAULT_BIBLE, **(bible or {})}
    return {
        "character_name": character.character_name,
        "appearance_prompt": character.appearance_prompt,
        "style_preset": character.style_preset,
        "visual_identity": character.visual_identity,
        "bible": card,
    }


def build_panel_prompt(
    panel: ComicPanel,
    character: CharacterConfig,
    style_prompt: str,
    bible: dict[str, Any] | None = None,
    use_ref: bool = False,
    abstract: bool = False,
    scene_first: bool = False,
) -> str:
    card = character_snapshot(character, bible)["bible"]
    if scene_first:
        exclusions = ["readable text"] if abstract else (panel.forbidden or [])
        scene = (
            "通用的日常环境，通过光线与姿态表达平静的回忆，不出现真实地名、机构或标识。"
            if abstract else panel.scene_desc
        )
        action = (
            f"通过自然动作表达{panel.emotion_label or '平静'}的情绪。"
            if abstract else panel.character_action
        )
        reference = (
            "参考图只用于辨认人物身份、五官比例、发型和画风，不锁定姿势、表情、视线或镜头。"
            "身体动作、视线方向和表情必须由本张动作决定，参考头像的正脸和中性表情不是本张动作要求。"
            "必须重新绘制新场景并改变姿势，"
            "不能复制参考图的背景、地点、道具、动作和构图；保留人物不等于保留整张画面。"
            if use_ref else "请从零绘制下述场景。"
        )
        species = (
            "主角必须是所述动物，不能变成人、兽耳人或人兽混合体。"
            if character.visual_identity == "animal" else
            "主角为正常人类，不能添加兽耳、尾巴或把宠物特征混入人物。"
        )
        expression = (
            "人物神态要自然、有生活感。平静或没有明显情绪时，"
            "眉眼、眼睑、嘴角和面部肌肉保持自然放松，避免呆滞凝视和紧绷的面部；"
            "这不等于必须微笑。若本张动作明确指定表情、视线或闭眼，以该要求为准，"
            "不添加原文未表达的情绪。"
            if character.visual_identity == "human" else ""
        )
        identity = project_identity(character.appearance_prompt, {
            key: card[key] for key in ("age_range", "hair", "outfit", "body", "features", "accessories")
            if card.get(key) and card.get(key) != DEFAULT_BIBLE.get(key)
        })
        traits = "; ".join(f"{key}: {value}" for key, value in identity.traits.items())
        context = f"{scene} {action}".lower()
        companion = (
            f"仅在本场景提及宠物时绘制宠物：{card.get('companion_dog')}。"
            if any(word in context for word in ("dog", "voonie", "小狗")) else ""
        )
        return (
            f"请绘制一幅全新的日记插图。必须实现的新场景（最高优先级）：{scene}。"
            f"必须表现的新动作：{action}。镜头：{panel.shot_type}。"
            f"{reference}主角外貌：{identity.appearance}。{species}"
            f"{expression}"
            f"人物固定属性（仅外貌）：{traits}。{companion}"
            f"画风与画幅要求：{style_prompt}；角色画面质感：{identity.rendering}。"
            "画面质感仅影响绘制风格，不能覆盖本张地点、光线、视线、动作和表情。"
            "只有场景明确要求时才出现其他人物，并保持配角次要。"
            "时间、天气、地点、关键物件和动作必须以本次新场景为准。"
            f"禁止：{', '.join(exclusions)}。无字幕、对话气泡、可读文字、水印；"
            "不重复肢体，不裁掉头部和关键动作。只输出一张完整插图。"
        )
    locked = ", ".join(card.get("locked") or [])
    forbidden = ", ".join(
        ["readable chinese text in the image"] if abstract
        else (panel.forbidden or ["readable chinese text in the image"])
    )

    ref_header = (
        "【STRICT CHARACTER REFERENCE】Use the reference image to lock the main protagonist's identity. "
        "Keep the same face, gender presentation, apparent age, hairstyle, hair color, outfit colors, and accessories. "
        "The scene and pose may change, but the protagonist must remain recognizably the same person. "
    ) if use_ref else ""

    context_str = f"{panel.scene_desc} {panel.character_action}".lower()
    dog_clause = (
        f"Companion Pet: {card.get('companion_dog')}. "
        if ("dog" in context_str or "voonie" in context_str or "小狗" in panel.scene_desc or "小狗" in panel.character_action)
        else ""
    )

    memory_clause = (
        "Create an abstract emotional memory illustration in a generic everyday setting. "
        f"Express the feeling of {panel.emotion_label or 'a calm reflective mood'} through pose, lighting, and color. "
        "Do not show named landmarks, public institutions, signs, maps, or readable place names. "
    ) if abstract else (
        f"Source-grounded memory: {panel.source_excerpt or panel.anchor_text}. "
        f"Scene change only: {panel.scene_desc}. Action: {panel.character_action}. Shot: {panel.shot_type}. "
    )

    if character.visual_identity == "animal":
        return (
            f"{ref_header}Illustrated diary panel. {style_prompt}. "
            f"The first-person protagonist is {character.appearance_prompt}; depict this animal literally, "
            "not a person, a human-animal hybrid, or a human with an animal tail. "
            "Keep its species, color, body shape and illustration style consistent across panels. "
            "Other people may appear only if the diary explicitly mentions them; keep them secondary "
            "and do not invent extra people or a different setting. "
            f"{memory_clause}"
            f"Negative constraints: {forbidden}. No speech balloons, captions or readable text. "
            "No human protagonist, hybrid anatomy, extra limbs, watermark or photorealistic collage."
        )

    return (
        f"{ref_header}Comic panel illustration. {style_prompt}. "
        f"Main protagonist: {character.appearance_prompt}. "
        "In every panel, the phrase 'main protagonist' refers to this exact same person and nobody else. "
        "Do not replace the protagonist with another person, change their gender presentation, hairstyle, face, age, or outfit. "
        "Show additional people only when the source-grounded memory explicitly requires them; they must look clearly different and remain secondary. "
        "The main protagonist is a human person with normal human anatomy. "
        "Never add animal ears, animal nose, muzzle, paws, fur, tail, or merge the companion pet into the human. "
        f"{dog_clause}"
        f"Age range: {card.get('age_range')}; hair: {card.get('hair')}; outfit: {card.get('outfit')}; "
        f"body: {card.get('body')}; features: {card.get('features')}; accessories: {card.get('accessories')}. "
        f"Keep locked traits unchanged: {locked}. "
        f"{memory_clause}"
        "Critical source facts must be visibly present and take priority over decorative choices, "
        "especially the stated time of day, weather, location, objects, and lighting. "
        f"Masterpiece, beautiful clean line art, luminous ambient lighting, rich color harmony. "
        f"Negative constraints: {forbidden}. No speech balloons, no captions, no readable text. "
        "Negative: human-animal hybrid, dog ears on a person, animal muzzle on a person, distorted anatomy, deformed fingers, extra limbs, watermark, blurry, low resolution."
    )
