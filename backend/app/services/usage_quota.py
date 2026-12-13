from dataclasses import dataclass
from typing import Literal

TierName = Literal["free", "plus", "pro"]


@dataclass(frozen=True)
class TierPolicy:
    tier: TierName
    quick_note_unlimited: bool
    monthly_illustration_limit: int
    max_panels_per_diary: int


TIER_POLICIES: dict[TierName, TierPolicy] = {
    "free": TierPolicy(tier="free", quick_note_unlimited=True, monthly_illustration_limit=6, max_panels_per_diary=3),
    "plus": TierPolicy(tier="plus", quick_note_unlimited=True, monthly_illustration_limit=45, max_panels_per_diary=4),
    "pro": TierPolicy(tier="pro", quick_note_unlimited=True, monthly_illustration_limit=150, max_panels_per_diary=5),
}


def get_tier_policy(tier: str | None) -> TierPolicy:
    if tier in TIER_POLICIES:
        return TIER_POLICIES[tier]  # type: ignore[index]
    return TIER_POLICIES["free"]


def evaluate_generation_quota(tier: str | None, used_this_month: int) -> dict[str, object]:
    """Check whether an account tier can start a new comic illustration job."""
    policy = get_tier_policy(tier)
    used = max(0, int(used_this_month))
    remaining = max(0, policy.monthly_illustration_limit - used)
    return {
        "tier": policy.tier,
        "quick_note_unlimited": policy.quick_note_unlimited,
        "monthly_limit": policy.monthly_illustration_limit,
        "used": used,
        "remaining": remaining,
        "allowed": remaining > 0,
        "max_panels_per_diary": policy.max_panels_per_diary,
    }
