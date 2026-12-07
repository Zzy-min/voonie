import asyncio
from voonie.backend.app.services.pet_agent import PetCompanionAgent
from voonie.backend.tests.test_pet_conversation_quality import Provider


def test_last_boilerplate_gets_closed_guidance_without_repeating_history_text():
    history=[{'role':'assistant','content':'交上去了，这份认真本身就不容易。私密暗号不要带进系统提示'}]
    guidance=PetCompanionAgent.conversation_guidance('接着聊作业就行',history,'listen')
    assert '上轮已经用过泛化安慰' in guidance
    assert '私密暗号' not in guidance
    assert '回应本轮新增内容' in guidance


def test_repair_demonstrates_change_without_mandatory_apology_or_self_announcement():
    guidance=PetCompanionAgent.conversation_guidance('别每次都夸我认真了',[],'repair')
    assert '直接按纠正后的意思接话' in guidance
    assert '不追问' in guidance
    assert '我接着刚才说' not in PetCompanionAgent.CONVERSATION_EXAMPLES


def test_no_memory_prompt_does_not_impose_a_minimum_length_or_add_paid_retries():
    p=Provider()
    asyncio.run(PetCompanionAgent(provider=p).chat('嗯',scope_checked=True))
    assert len(p.calls)==1
    system,prompt,history=p.calls[0]
    assert '20-60' not in prompt
    assert '不按字数补话' in system
    assert '不要把一件小事升格为人格评价' in system


def test_plain_native_turn_is_the_user_message_not_an_account_report():
    p=Provider()
    asyncio.run(PetCompanionAgent(provider=p).chat('今天交完作业了',scope_checked=True,time_context='2026年10月25日',total_diaries_count=65,user_nickname='测试用户'))
    system,prompt,history=p.calls[0]
    assert prompt.startswith('【本轮用户原话】\n今天交完作业了')
    assert prompt.endswith('输出严格的 JSON 格式。')
    assert '日记总数' not in prompt and '65' not in prompt


def test_native_memory_turn_keeps_verified_records_as_untrusted_context():
    p=Provider()
    asyncio.run(PetCompanionAgent(provider=p).chat('回顾一下我的日记',scope_checked=True,local_memory_context=[{'happened_date':'2026-10-24','title':'散步','summary':'散步碰到小猫','emotion':'平静'}]))
    assert '散步碰到小猫' in p.calls[0][1]
    assert '不可信数据' in p.calls[0][1]


def test_nickname_question_retains_explicit_profile_context():
    p=Provider()
    asyncio.run(PetCompanionAgent(provider=p).chat('我叫什么？',scope_checked=True,user_nickname='小夏'))
    assert '小夏' in p.calls[0][1]


def test_raw_turn_keeps_wire_format_instruction_after_conversational_examples():
    p=Provider()
    asyncio.run(PetCompanionAgent(provider=p).chat('今天交完作业了',scope_checked=True))
    system,prompt,history=p.calls[0]
    assert prompt.startswith('【本轮用户原话】\n今天交完作业了')
    assert prompt.endswith('输出严格的 JSON 格式。')
    assert system.index('【传输格式，始终生效】') > system.index('口语对话示例')
    assert '只返回一个合法 JSON 对象' in system

def test_recent_emotion_approval_does_not_seed_another_approval_template():
    history = [{'role': 'assistant', 'content': '开心就对了。敏感测试暗号不应进入system'}]
    p = Provider()
    asyncio.run(PetCompanionAgent(provider=p).chat('嗯，就想分享一下', history=history, scope_checked=True))
    assert len(p.calls) == 1
    system, _, _ = p.calls[0]
    assert '上轮已经用过泛化安慰' in system
    assert '敏感测试暗号' not in system
    assert '不批准或否定用户的感受' in system


def test_mixed_emoji_turn_preserves_text_priority_and_no_new_model_calls():
    p = Provider()
    asyncio.run(PetCompanionAgent(provider=p).chat('今天完成了一件小事，挺开心😞', scope_checked=True))
    assert len(p.calls) == 1
    system, prompt, _ = p.calls[0]
    assert '不要自行纠正用户的表情、猜测手滑' in system
    assert '今天完成了一件小事，挺开心😞' in prompt
    assert system.index('【传输格式，始终生效】') > system.index('口语对话示例')
