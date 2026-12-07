import asyncio
import io
from concurrent.futures import ThreadPoolExecutor
import threading
import time

from PIL import Image
import pytest

from voonie.backend.app.models.schemas import CharacterConfig
from voonie.backend.app.services.identity_portrait_cache import (
    IdentityPortraitCache, IdentityPortraitUnavailable, identity_spec,
)


def picture():
    output = io.BytesIO()
    Image.new("RGB", (1400, 1000), "white").save(output, "PNG")
    return output.getvalue()


def test_owner_isolation_nonrenewing_expiry_and_capacity():
    async def run():
        now = [0]
        cache = IdentityPortraitCache(ttl=10, capacity=2, clock=lambda: now[0])
        calls = []
        async def generate():
            calls.append(1)
            return picture()
        image, hit = await cache.get("owner", "a", generate)
        assert not hit
        with Image.open(io.BytesIO(image)) as result:
            assert result.size == (1024, 731) and result.format == "JPEG"
        now[0] = 9
        assert (await cache.get("owner", "a", generate))[1]
        assert not (await cache.get("other", "a", generate))[1]
        now[0] = 11
        assert not (await cache.get("owner", "a", generate))[1]
        assert len(calls) == 3
        await cache.get("owner", "b", generate)
        assert len(cache.entries) == 2 and ("other", None, "a") not in cache.entries
        cache.clear_owner("owner")
        assert not cache.entries
    asyncio.run(run())


@pytest.mark.parametrize("changed", ["appearance", "bible", "seed", "style", "model", "version"])
def test_character_spec_changes_invalidate_fingerprint(changed):
    character = CharacterConfig()
    original, prompt = identity_spec(character, None, 1, "watercolor", "model-a", ("char", 1))
    values = [character, None, 1, "watercolor", "model-a", ("char", 1)]
    if changed == "appearance":
        values[0] = character.model_copy(update={"appearance_prompt": "different hair"})
    elif changed == "bible":
        values[1] = {"hair": "different hair"}
    else:
        values[{"seed": 2, "style": 3, "model": 4, "version": 5}[changed]] = "changed"
    assert identity_spec(*values)[0] != original
    assert "纯白背景" in prompt and "companion_dog" not in prompt
    assert "头顶至锁骨" in prompt and "正面自然站立" not in prompt


def test_cancelled_waiter_does_not_duplicate_paid_generation():
    async def run():
        cache = IdentityPortraitCache()
        entered, release = asyncio.Event(), asyncio.Event()
        calls = []
        async def generate():
            calls.append(1)
            entered.set()
            await release.wait()
            return picture()
        first = asyncio.create_task(cache.get("owner", "same", generate))
        await entered.wait()
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        second = asyncio.create_task(cache.get("owner", "same", generate))
        release.set()
        await second
        assert len(calls) == 1
        assert (await cache.get("owner", "same", generate))[1]
    asyncio.run(run())


def test_failed_generation_cools_down_and_invalid_images_are_not_cached():
    async def run():
        now = [0]
        cache = IdentityPortraitCache(clock=lambda: now[0])
        calls = []
        async def generate():
            calls.append(1)
            return b"invalid image"
        for _ in range(2):
            with pytest.raises(IdentityPortraitUnavailable):
                await cache.get("owner", "same", generate)
        assert len(calls) == 1 and not cache.entries
        now[0] = 121
        with pytest.raises(IdentityPortraitUnavailable):
            await cache.get("owner", "same", generate)
        assert len(calls) == 2
    asyncio.run(run())


def test_user_deletion_cancels_pending_asset_and_prevents_repopulation():
    async def run():
        cache = IdentityPortraitCache()
        entered = asyncio.Event()
        async def generate():
            entered.set()
            await asyncio.Event().wait()
        waiter = asyncio.create_task(cache.get("owner", "same", generate))
        await entered.wait()
        cache.clear_owner("owner")
        with pytest.raises(IdentityPortraitUnavailable):
            await waiter
        assert not cache.entries and not cache.pending
    asyncio.run(run())


def test_shared_generation_across_real_job_threads_and_event_loops():
    cache = IdentityPortraitCache()
    entered, release, second_entered = threading.Event(), threading.Event(), threading.Event()
    calls = []
    async def generate():
        calls.append(1)
        entered.set()
        assert await asyncio.to_thread(release.wait, 3)
        return picture()
    def request(second=False):
        if second:
            second_entered.set()
        return asyncio.run(cache.get("owner", "same", generate))
    with ThreadPoolExecutor(max_workers=2) as executor:
        first = executor.submit(request)
        assert entered.wait(2)
        second = executor.submit(request, True)
        assert second_entered.wait(2)
        release.set()
        assert first.result(timeout=4)[0] == second.result(timeout=4)[0]
    assert len(calls) == 1
    cache.clear_owner("owner")


def test_expiry_runs_after_original_job_loop_is_closed():
    cache = IdentityPortraitCache(ttl=0.02)
    async def generate():
        return picture()
    asyncio.run(cache.get("owner", "same", generate))
    deadline = time.monotonic() + 1
    while cache.entries and time.monotonic() < deadline:
        time.sleep(0.01)
    assert not cache.entries


def test_owner_revocation_from_different_thread_is_business_failure():
    cache = IdentityPortraitCache()
    entered = threading.Event()
    async def generate():
        entered.set()
        await asyncio.Event().wait()
    def request():
        return asyncio.run(cache.get("owner", "same", generate))
    with ThreadPoolExecutor(max_workers=1) as executor:
        waiting = executor.submit(request)
        assert entered.wait(2)
        cache.clear_owner("owner")
        with pytest.raises(IdentityPortraitUnavailable):
            waiting.result(timeout=3)
    assert not cache.entries and not cache.pending


def test_character_revocation_does_not_remove_other_character():
    async def run():
        cache = IdentityPortraitCache()
        async def generate():
            return picture()
        await cache.get("owner", "a", generate, scope="first")
        await cache.get("owner", "b", generate, scope="second")
        cache.clear_character("owner", "first")
        assert list(cache.entries) == [("owner", "second", "b")]
        cache.clear_owner("owner")
    asyncio.run(run())
