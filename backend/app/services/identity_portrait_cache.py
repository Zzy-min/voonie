"""Short-lived, process-local identity assets; never cache a diary scene here."""
import asyncio
from collections import OrderedDict
from concurrent.futures import Future
import hashlib
import io
import json
import time
import threading
import weakref

from PIL import Image, ImageOps

from voonie.backend.app.services.prompt_builder import DEFAULT_BIBLE, character_snapshot
from voonie.backend.app.services.identity_prompt import project_identity


class IdentityPortraitUnavailable(RuntimeError):
    pass


def _expire_weak(reference):
    cache = reference()
    if cache is not None:
        cache.expire()


def identity_spec(character, bible, seed, style, model, version=None):
    snapshot = character_snapshot(character, bible)
    material = {"schema": 3, "character": snapshot, "seed": seed,
                "style": style, "model": model, "version": version}
    fingerprint = hashlib.sha256(json.dumps(material, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    identity = project_identity(character.appearance_prompt, {
        key: snapshot["bible"][key]
        for key in ("age_range", "hair", "outfit", "body", "features", "accessories")
        if snapshot["bible"].get(key) and snapshot["bible"][key] != DEFAULT_BIBLE.get(key)
    })
    species = "必须是描述中的动物，不是人或人兽混合体。" if character.visual_identity == "animal" else "主角是正常人类，不添加动物特征。"
    prompt = (
        "请绘制独立人物设定图，纯白背景，仅一个主角。"
        + ("仅绘制头顶至锁骨的头像，保留五官和发型，中性自然表情，不绘制全身、手臂或身体动作。"
           if character.visual_identity == "human" else "完整绘制动物外形，自然姿态。")
        + "不要加入场景、桌椅、窗户、植物、交通工具、宠物或道具。"
        f"主角外貌：{identity.appearance}。{species}"
        f"固定特征：{json.dumps(identity.traits, ensure_ascii=False)}。"
        f"画风：{style}；角色画面质感：{identity.rendering}。"
        "无文字、标识、气泡、水印或拼贴。"
    )
    return fingerprint, prompt


def _normalize(data):
    if len(data) > 10 * 1024 * 1024:
        raise ValueError("Identity image too large")
    with Image.open(io.BytesIO(data)) as source:
        if source.width * source.height > 16_000_000:
            raise ValueError("Identity image dimensions too large")
        image = ImageOps.exif_transpose(source)
        image.thumbnail((1024, 1024))
        rgba = image.convert("RGBA")
        canvas = Image.new("RGB", image.size, "white")
        canvas.paste(rgba, mask=rgba.getchannel("A"))
        output = io.BytesIO()
        canvas.save(output, "JPEG", quality=85)
    result = output.getvalue()
    if len(result) > 1024 * 1024:
        raise ValueError("Normalized identity image too large")
    return result


class IdentityPortraitCache:
    def __init__(self, ttl=3600, capacity=16, clock=time.monotonic):
        self.ttl = min(3600, max(0, ttl))
        self.capacity = capacity
        self.clock = clock
        self.entries = OrderedDict()
        self.pending = {}
        self.failures = OrderedDict()
        self._lock = threading.Lock()
        self._timer = None

    def _schedule_locked(self):
        if self._timer is not None:
            self._timer.cancel()
        deadlines = [deadline for deadline, _ in self.entries.values()] + list(self.failures.values())
        if deadlines:
            self._timer = threading.Timer(max(0.01, min(deadlines) - self.clock()), _expire_weak,
                                          args=(weakref.ref(self),))
            self._timer.daemon = True
            self._timer.start()
        else:
            self._timer = None

    def expire(self):
        with self._lock:
            self._expire_locked()
            self._schedule_locked()

    def _expire_locked(self):
        now = self.clock()
        for key, (deadline, _) in list(self.entries.items()):
            if deadline <= now:
                self.entries.pop(key, None)
        for key, deadline in list(self.failures.items()):
            if deadline <= now:
                self.failures.pop(key, None)

    def clear_owner(self, owner):
        self._revoke(lambda key: key[0] == owner)

    def clear_character(self, owner, character_id):
        self._revoke(lambda key: key[0] == owner and key[1] == character_id)

    def _revoke(self, matches):
        revoked = []
        with self._lock:
            for collection in (self.entries, self.failures):
                for key in list(collection):
                    if matches(key):
                        collection.pop(key, None)
            for key, flight in list(self.pending.items()):
                if matches(key):
                    self.pending.pop(key)
                    future, task, loop = flight
                    if not future.done():
                        future.set_exception(IdentityPortraitUnavailable("人物设定已失效，请重新生成"))
                    revoked.append((task, loop))
            self._schedule_locked()
        for task, loop in revoked:
            try:
                loop.call_soon_threadsafe(task.cancel)
            except RuntimeError:
                pass  # The generation loop has already shut down.

    async def get(self, owner, fingerprint, generate, *, scope=None):
        key = (owner, scope, fingerprint)
        with self._lock:
            self._expire_locked()
            if key in self.entries:
                self.entries.move_to_end(key)
                return self.entries[key][1], True
            if key in self.failures:
                raise IdentityPortraitUnavailable("人物设定图暂不可用，请稍后重试；日记原文已保留")
            if key not in self.pending:
                if len(self.pending) >= 2:
                    raise IdentityPortraitUnavailable("人物设定图生成繁忙，请稍后重试")
                future = Future()
                loop = asyncio.get_running_loop()
                task = loop.create_task(self._produce(key, future, generate))
                task.add_done_callback(lambda result: self._task_done(key, future, result))
                self.pending[key] = (future, task, loop)
            future = self.pending[key][0]
        # Each job has its own thread/loop. Share a thread-safe concurrent
        # Future, never an asyncio.Task belonging to another job's loop.
        wrapped = asyncio.wrap_future(future)
        wrapped.add_done_callback(lambda result: None if result.cancelled() else result.exception())
        return await asyncio.shield(wrapped), False

    def _task_done(self, key, future, task):
        if not task.cancelled():
            task.exception()
        with self._lock:
            if not future.done():
                self.failures[key] = self.clock() + 120
                while len(self.failures) > self.capacity:
                    self.failures.popitem(last=False)
                self._schedule_locked()
                future.set_exception(IdentityPortraitUnavailable("人物设定图生成已中止，请稍后重试"))
            if key in self.pending and self.pending[key][0] is future:
                self.pending.pop(key, None)

    async def _produce(self, key, future, generate):
        try:
            async with asyncio.timeout(30):
                data = await generate()
                compact = await asyncio.to_thread(_normalize, data)
            with self._lock:
                if future.done():
                    return
                self.entries[key] = (self.clock() + self.ttl, compact)
                while len(self.entries) > self.capacity:
                    self.entries.popitem(last=False)
                self._schedule_locked()
                future.set_result(compact)
        except (Exception, asyncio.CancelledError):
            with self._lock:
                if not future.done():
                    self.failures[key] = self.clock() + 120
                    while len(self.failures) > self.capacity:
                        self.failures.popitem(last=False)
                    self._schedule_locked()
                    future.set_exception(IdentityPortraitUnavailable("人物设定图生成失败，请稍后重试；日记原文已保留"))
        finally:
            with self._lock:
                if key in self.pending and self.pending[key][0] is future:
                    self.pending.pop(key, None)
