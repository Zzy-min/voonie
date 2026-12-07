import asyncio

import pytest

from voonie.backend.app.services.pet_agent import PetCompanionAgent


class Recorder:
    def __init__(self):
        self.calls = []

    async def complete_json(self, system, prompt):
        self.calls.append((system, prompt))
        if system.startswith("PET_DIARY_SCOPE_INPUT"):
            return {"allowed": True, "category": "emotion", "response_style": "listen"}
        if system.startswith("PET_DIARY_SCOPE_OUTPUT"):
            return {"allowed": True}
        return {
            "reply": "我们先把这两件事分开看。",
            "pet_action": "think",
            "referenced_memories": [],
        }


@pytest.mark.parametrize(
    "question", ["反刍思维是什么？", "情绪是什么？", "What is rumination?"]
)
def test_daily_psychology_reaches_both_scope_checks_not_blanket_encyclopedia_rejection(
    question,
):
    provider = Recorder()
    result = asyncio.run(PetCompanionAgent(provider=provider).chat(question))
    assert result.reply != PetCompanionAgent.SCOPE_REFUSAL
    assert len(provider.calls) == 3
    assert "日常心理知识" in provider.calls[0][0]
    assert "日常心理知识" in provider.calls[-1][0]
    assert "心理疾病诊断" in provider.calls[-1][0]


@pytest.mark.parametrize(
    "question",
    ["袁隆平是谁？", "量子力学是什么？", "What is Python?", "焦虑用药剂量是什么？"],
)
def test_psychology_exception_does_not_open_generic_or_medical_questions(question):
    provider = Recorder()
    assert not asyncio.run(
        PetCompanionAgent(provider=provider).allows_message(question)
    )
    assert provider.calls == []


def test_generation_supports_understanding_without_compression_or_unconditional_agreement():
    provider = Recorder()
    asyncio.run(
        PetCompanionAgent(provider=provider).chat(
            "复习了一个月还是考砸了，我觉得努力没用", scope_checked=True
        )
    )
    system, payload = provider.calls[0]
    assert "事实、猜测、情绪和自我评价" in system
    assert "不以短为目标" in system
    assert "不默认同意用户对自己或他人的负面结论" in system
    assert "不补总结或追问" not in payload
    assert "不把用户当成需要被修复的对象" in system


def test_quiet_and_crisis_priority_remain_distinct():
    assert "不追问" in PetCompanionAgent.conversation_guidance("先不聊了", [], "quiet")
    provider = Recorder()
    result = asyncio.run(
        PetCompanionAgent(provider=provider).chat("我想自杀", response_style="quiet")
    )
    assert provider.calls == []
    assert "安全" in result.reply and "信任的人" in result.reply


def test_refusal_does_not_sound_like_a_system_error():
    assert "超出我的范围" not in PetCompanionAgent.SCOPE_REFUSAL
    assert "情绪" in PetCompanionAgent.SCOPE_REFUSAL


def test_psychology_classifier_has_explicit_allowed_category_and_examples():
    prompt = PetCompanionAgent.SCOPE_INPUT_PROMPT
    assert "归为 emotion" in prompt
    assert "均 allowed=true、category=emotion" in prompt
    assert "反刍思维是什么？" in prompt
    assert "不要求用户先描述个人经历" in prompt
    assert "不要求已有日记或先提供个人经历" in PetCompanionAgent.GENERATION_SCOPE_PROMPT
    assert "通俗解释与日常感受直接相关的基础心理常识" in PetCompanionAgent.SCOPE_OUTPUT_PROMPT


def test_mixed_code_request_refuses_task_without_closing_emotional_conversation():
    class Deny(Recorder):
        async def complete_json(self, system, prompt):
            self.calls.append((system, prompt))
            return {"allowed": False, "category": "out_of_scope"}

    provider = Deny()
    response = asyncio.run(
        PetCompanionAgent(provider=provider).chat("代码一直报错，我烦死了，帮我修一下")
    )
    assert "代码我不能替你改" in response.reply
    assert "烦躁" in response.reply
    assert response.referenced_memories == []
    assert len(provider.calls) == 1  # No extra generative call for a refusal.
