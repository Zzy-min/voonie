from datetime import datetime
import hashlib
import json
from typing import Any, Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from voonie.backend.app.api.deps import get_current_user
from voonie.backend.app.api.content_review import review_text
from voonie.backend.app.db.models import DiaryArtifact, DiaryEntry, MemoryItem, User
from voonie.backend.app.db.session import get_db
from voonie.backend.app.models.schemas import PetChatRequest, PetChatResponse
from voonie.backend.app.services.pet_agent import PetCompanionAgent
from voonie.backend.app.services.weekly_letter_service import build_companion_growth, build_weekly_letter
import logging
import time


router = APIRouter(prefix="/pet", tags=["Pet Companion"])
retrieval_logger = logging.getLogger("voonie.retrieval")


def pet_chat_result(response: PetChatResponse, stream: bool):
    if not stream:
        return response

    async def events():
        for token in response.reply:
            yield f"event: token\ndata: {json.dumps({'token': token}, ensure_ascii=False)}\n\n"
        payload = {"pet_action": response.pet_action, "referenced_memories": response.referenced_memories or []}
        yield f"event: action\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n"

    return StreamingResponse(events(), media_type="text/event-stream")


@router.post("/chat")
async def chat_with_pet(
    req: PetChatRequest,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """与小宠物聊天（自动接入用户账户数据、昵称、最近日记与心情）。"""
    await review_text(request, current_user, req.message)
    await request.app.state.rate_limiter.consume(
        db,
        current_user.id,
        "chat",
        request.app.state.settings.CHAT_HOURLY_LIMIT,
    )

    history_list = [h.model_dump(mode="json") for h in req.history] if req.history else None
    scope_started = time.perf_counter()
    turn = await request.app.state.pet_agent.classify_message(req.message, history_list)
    logging.getLogger("voonie.performance").info("pet_scope_ms=%d", int((time.perf_counter() - scope_started) * 1000))
    if not turn.allowed:
        response = PetCompanionAgent.scope_refusal(req.message)
        await review_text(request, current_user, response.reply)
        return pet_chat_result(response, req.stream)

    # 1. Real-time Chinese clock context
    now_cn = datetime.now(ZoneInfo("Asia/Shanghai"))
    hour = now_cn.hour
    time_period = "深夜" if hour < 6 else "早晨" if hour < 11 else "中午" if hour < 14 else "下午" if hour < 18 else "晚上"
    weekdays = ["星期一", "星期二", "星期三", "星期四", "星期五", "星期六", "星期日"]
    time_context = f"{now_cn.strftime('%Y年%m月%d日')} {weekdays[now_cn.weekday()]} {time_period} {now_cn.strftime('%H:%M')}"

    # 2. User Profile Data
    nickname = req.user_nickname or current_user.nickname or "小主人"
    user_quote = getattr(current_user, "quote", "") or ""
    user_quote_note = getattr(current_user, "quote_note", "") or ""

    memory_query = PetCompanionAgent.memory_query(req.message, history_list)
    needs_memory = bool(current_user.memory_opt_in and PetCompanionAgent.should_retrieve_memory(memory_query, history_list))
    query_started = time.perf_counter()
    # 3. Query Total Diaries and Recent Diary Entries & Artifacts
    total_diaries = (
        await db.scalar(
            select(func.count()).select_from(DiaryArtifact).where(DiaryArtifact.user_id == current_user.id)
        )
    ) or 0 if needs_memory else 0

    # Use the matching server-side records below. Mixing five unrelated recent
    # diaries into an explicit historical request encouraged confident wrong dates.
    recent_diaries_list: list[dict[str, Any]] = []
    recent_mood = "未知（没有可用的心情记录，不推断用户当前心情）"

    # Contextual memory retrieval decision
    # Historical context is always loaded from the authenticated user's server-side data.
    # Client-supplied memory is intentionally ignored because it can be stale, cross-account,
    # or forged and must never be presented to the model as trusted diary history.
    context_items = []
    should_retrieve = needs_memory
    retrieval_reason = "memory_disabled" if not current_user.memory_opt_in else "no_history_intent"
    if should_retrieve:
        try:
            context_items = await request.app.state.memory_service.search(db, current_user.id, memory_query, limit=5)
            retrieval_reason = "explicit_history_query" if context_items else "no_candidates"
        except Exception:
            context_items = []
            retrieval_reason = "search_error"
    # 在调用外部模型前重新从数据库读取隐私开关，避免并发关闭记忆后仍使用旧 ORM 快照。
    memory_still_enabled = bool(
        await db.scalar(select(User.memory_opt_in).where(User.id == current_user.id))
    )
    if not memory_still_enabled:
        recent_diaries_list = []
        context_items = []
        recent_mood = "未知（记忆已关闭，不推断用户当前心情）"
        should_retrieve = False
        retrieval_reason = "memory_disabled"

    retrieval_logger.info(json.dumps({
        "event": "retrieval_decision",
        "user_id_hash": hashlib.sha256(current_user.id.encode()).hexdigest()[:16],
        "triggered": should_retrieve,
        "reason": retrieval_reason,
        "candidate_count": len(context_items),
        "selected_count": len(context_items),
    }, separators=(",", ":")))

    logging.getLogger("voonie.performance").info("pet_query_ms=%d", int((time.perf_counter() - query_started) * 1000))
    model_started = time.perf_counter()
    response = await request.app.state.pet_agent.chat(
        message=req.message,
        pet_name=req.pet_name or "Voonie",
        pet_type=req.pet_type or "dog",
        user_nickname=nickname,
        scope_checked=True,
        response_style=turn.response_style,
        user_quote=user_quote,
        user_quote_note=user_quote_note,
        time_context=time_context,
        today_date=now_cn.date().isoformat(),
        total_diaries_count=total_diaries,
        recent_diaries=recent_diaries_list,
        history=history_list,
        local_memory_context=context_items,
        recent_mood_trend=recent_mood,
    )
    logging.getLogger("voonie.performance").info("pet_model_ms=%d", int((time.perf_counter() - model_started) * 1000))
    review_started = time.perf_counter()
    await review_text(request, current_user, response.reply)
    logging.getLogger("voonie.performance").info("pet_review_ms=%d", int((time.perf_counter() - review_started) * 1000))
    return pet_chat_result(response, req.stream)


@router.get("/status")
async def get_pet_status(pet_name: str = "Voonie", _current_user: User = Depends(get_current_user)):
    return {
        "pet_name": pet_name,
        "greeting": "想聊什么都可以慢慢说，今天的事、这会儿的心情，或者发个表情也行。",
        "idle_animations": ["sleep", "look_around", "write_diary", "happy_dance"],
        "status": "ready",
    }


@router.get("/memories")
async def get_pet_memories(
    query: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    if not current_user.memory_opt_in:
        return []
    rows = (await db.scalars(
        select(MemoryItem).where(MemoryItem.user_id == current_user.id).order_by(MemoryItem.happened_on.desc())
    )).all()
    return [
        {
            "id": item.id,
            "title": item.title,
            "happened_date": (item.happened_on or item.created_at).date().isoformat(),
            "summary": item.summary,
            "emotion": item.emotion,
            "mood_score": item.mood_score,
        }
        for item in rows
        if not query or query in f"{item.title} {item.summary}"
    ][:10]


@router.get("/companion-growth")
async def get_companion_growth(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    return await build_companion_growth(db, current_user.id)


@router.get("/weekly-letter")
async def get_weekly_letter(
    days: int = Query(default=7, ge=1, le=30),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    return await build_weekly_letter(db, current_user.id, days=days)
