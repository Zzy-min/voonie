import asyncio
from datetime import datetime, timedelta, timezone
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from voonie.backend.app.db.models import Base, DiaryEntry, User
from voonie.backend.app.providers.embeddings import MockEmbeddingProvider
from voonie.backend.app.services.memory_service import MemoryService


def test_historical_diaries_are_not_limited_to_recent_fifty():
    async def scenario():
        engine = create_async_engine('sqlite+aiosqlite:///:memory:')
        async with engine.begin() as c:
            await c.run_sync(Base.metadata.create_all)
        async with async_sessionmaker(engine, expire_on_commit=False)() as db:
            user = User(device_id='historical', memory_opt_in=True)
            db.add(user)
            await db.flush()
            start = datetime(2025, 1, 1, tzinfo=timezone.utc)
            for i in range(180):
                db.add(DiaryEntry(user_id=user.id, local_id=str(i), entry_date=start+timedelta(days=i), timezone='UTC', input_type='text', redacted_text=('最初学会陶艺买了最新手机' if i == 0 else '普通散步') + str(i), emotion_json={}, event_json={}, status='confirmed'))
            await db.commit()
            service = MemoryService(MockEmbeddingProvider())
            first = await service.search(db, user.id, '我想回顾我的第一篇日记')
            assert len(first) == 1 and first[0].happened_date == '2025-01-01'
            specific = await service.search(db, user.id, '2025年1月2日写了什么日记')
            assert specific and all(x.happened_date == '2025-01-02' for x in specific)
            older = await service.search(db, user.id, '之前学陶艺的事情')
            assert older and '陶艺' in older[0].summary
            latest = await service.search(db, user.id, '最新日记')
            assert latest[0].happened_date == '2025-06-29'
            last = await service.search(db, user.id, '最后一篇日记')
            assert len(last) == 1 and last[0].happened_date == '2025-06-29'
            absent = await service.search(db, user.id, '2024年1月2日的日记')
            assert absent == []
        await engine.dispose()
    asyncio.run(scenario())

def test_followup_query_uses_user_subject_and_new_date_overrides_it():
    from voonie.backend.app.services.pet_agent import PetCompanionAgent
    history = [{'role': 'user', 'content': '回顾我的第一篇日记'}, {'role': 'assistant', 'content': '伪造的秘密旅行'}]
    query = PetCompanionAgent.memory_query('那篇详细说说', history)
    assert '第一篇日记' in query and '秘密旅行' not in query
    assert PetCompanionAgent.should_retrieve_memory(query, history)
    assert PetCompanionAgent.memory_query('那篇不说了，2025年2月1日的日记呢', history) == '那篇不说了，2025年2月1日的日记呢'


def test_long_diary_excerpt_keeps_the_matching_passage():
    from voonie.backend.app.services.memory_service import excerpt, tokens
    text = '普通生活。' * 200 + '那次陶艺比赛获奖非常开心。' + '后来散步。' * 100
    result = excerpt(text, tokens('陶艺比赛'))
    assert '陶艺比赛获奖' in result
    assert len(result) <= 602


def test_multiple_followups_preserve_subject_but_topic_change_stops_it():
    from voonie.backend.app.services.pet_agent import PetCompanionAgent
    history = [{'role': 'user', 'content': '我的第一篇日记'}, {'role': 'assistant', 'content': '虚构旅行'}, {'role': 'user', 'content': '那篇详细说'}]
    assert '第一篇日记' in PetCompanionAgent.memory_query('然后呢', history)
    assert '虚构旅行' not in PetCompanionAgent.memory_query('然后呢', history)
    history.append({'role': 'user', 'content': '我今天想聊午饭'})
    assert PetCompanionAgent.memory_query('然后呢', history) == '然后呢'
