"""Conservative, local projection of mixed character descriptions for Qwen.

This handles explicit pose/environment wording, not arbitrary natural language.
Unknown fragments survive; the saved character and its cache input stay intact.
"""
from dataclasses import dataclass
import re
from typing import Any


_SEPARATORS = re.compile(r"[,，;；。\n]+|(?=\bwearing\b|穿着|戴着|留着)", re.IGNORECASE)
# Remove bounded, explicit location modifiers before considering an unknown
# trailing action clause; identity can occur on either side of these modifiers.
_SETTING_MODIFIER = re.compile(
    r"(?:站在|坐在|走在|躺在|蹲在)?(?:窗边|窗前|公园里|办公室里)(?:的)?|"
    r"\b(?:(?:standing|sitting|seated|walking)\s+)?"
    r"(?:by|beside|near|in)\s+(?:(?:a|the)\s+)?(?:window|room|office|kitchen|park)\b",
    re.IGNORECASE,
)
# Remove expression adjectives without losing the subject in e.g. "smiling woman".
_EXPRESSION = re.compile(
    r"\b(?:(?:no|not|do not)\s+)?(?:smiling|cheerful|joyful|happy|sad|expressionless)\b"
    r"(?![- ](?:face|shaped)\b)|"
    r"(?:不要|没有|不)?(?:面带微笑|微笑|笑容满面|闭眼|睁眼)"
    r"(?!纹身|图案|印花|花纹|标志)(?:的)?|(?:坐姿|站姿)(?:的)?|"
    r"\b(?:standing(?![- ]collar\b)|sitting|seated|walking(?!\s+(?:stick|cane)\b)|"
    r"running(?!\s+(?:shoes|jacket|shorts|shirt|pants|vest)\b)|lying|kneeling|crouching)\b",
    re.IGNORECASE,
)
# These introduce a transient condition. Keep any identity preceding it in the
# same fragment (e.g. "woman with curly hair standing beside a window").
_TRANSIENT = re.compile(
    r"(?:柔和|温柔|坚定|平静|忧伤|锐利|深情|慵懒)?(?:眼神|目光|表情|笑容)|"
    r"(?:慵懒|优雅|活泼|忧郁|开朗)(?:(?:而)?优雅)?气质|"
    r"窗边|窗前|(?:柔和|温暖|明亮|昏暗)?(?:侧逆光|逆光|自然光|柔光|灯光|阳光(?!男孩|女孩|少年|青年))|日落|夜景|"
    r"坐在|站在|走在|行走|奔跑|躺在|蹲在|抬头|低头|侧头|看向|望向|注视|"
    r"\b(?:(?:standing|sitting|seated|walking|running|lying|kneeling|crouching)"
    r"\s+(?:by|in|on|at|with|beside|near|under|toward|away|forward|backward)\b|"
    r"looking(?!\s+glass\b)|gazing|staring|smile|expression|pose|posture|"
    r"(?:soft|gentle|neutral|sad|happy)\s+(?:gaze|expression)|"
    r"by\s+(?:a\s+|the\s+)?window|beside\s+(?:a\s+|the\s+)?window|"
    r"in\s+(?:a\s+|the\s+)?(?:room|office|kitchen|park)|"
    r"(?:soft\s+|natural\s+|window\s+)?lighting|backlit|sunset)\b",
    re.IGNORECASE,
)
_TRAILING_JOIN = re.compile(r"(?:\s+\b(?:and|with|who is|is|in|a|under)\b|[、：: ]|并且|并|且|带着|带有|有着)+$", re.IGNORECASE)
_RENDERING = re.compile(
    r"(?:写实人像|写实|水彩|电影质感|细腻皮肤质感|浅景深|构图干净|"
    r"高清\s*8k|色彩柔和|高级氛围感|"
    r"photorealistic|watercolor|cinematic|shallow depth of field|soft colors|8k)",
    re.IGNORECASE,
)


@dataclass(frozen=True)
class IdentityPrompt:
    appearance: str
    traits: dict[str, str]
    rendering: str


def _project_text(text: str) -> tuple[str, str]:
    identity, rendering = [], []
    for fragment in _SEPARATORS.split(text):
        fragment = _SETTING_MODIFIER.sub("", fragment).strip()
        transient = _TRANSIENT.search(fragment)
        if transient:
            fragment = fragment[:transient.start()]
        fragment = _EXPRESSION.sub("", fragment).strip()
        fragment = _TRAILING_JOIN.sub("", fragment).strip()
        if not fragment or fragment.lower() in {"a", "an", "the", "no", "not", "with", "without"}:
            continue
        (rendering if _RENDERING.fullmatch(fragment) else identity).append(fragment)
    return "; ".join(identity), "; ".join(rendering)


def project_identity(appearance: str, traits: dict[str, Any]) -> IdentityPrompt:
    """Return prompt-only fields; never fall back to rejected raw text."""
    identity, rendering = _project_text(appearance)
    projected = {}
    styles = [rendering] if rendering else []
    for key, value in traits.items():
        if not isinstance(value, str):
            continue
        fixed, style = _project_text(value)
        if fixed:
            projected[key] = fixed
        if style:
            styles.append(style)
    return IdentityPrompt(identity, projected, "; ".join(styles))
