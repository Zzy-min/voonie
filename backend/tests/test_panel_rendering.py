import asyncio
import threading

import pytest

from voonie.backend.app.models.schemas import CharacterConfig, ComicPanel
from voonie.backend.app.services.image_gen_service import ImageGenService
from voonie.backend.app.services.panel_rendering import PanelRenderingStopped, render_diary_panels


def panels(count):
    return [ComicPanel(panel_id=i, scene_desc="公园", character_action="散步") for i in range(1, count + 1)]


async def accept(completed, total):
    assert 0 < completed <= total
    return True


def test_reference_allows_parallel_start_and_preserves_order(tmp_path):
    async def run():
        both_started = asyncio.Event()
        second_done = asyncio.Event()
        started = []
        progress = []

        async def render(item, reference):
            index, _ = item
            assert reference == b"identity"
            started.append(index)
            if len(started) == 2:
                both_started.set()
            await asyncio.wait_for(both_started.wait(), 2)
            if index == 1:
                await asyncio.wait_for(second_done.wait(), 2)
            else:
                second_done.set()
            return index, tmp_path / str(index), str(index)

        async def report(n, total):
            progress.append(n)
            return await accept(n, total)

        result = await render_diary_panels(panels(2), render, report, lambda path: None, b"identity")
        assert [r[0] for r in result] == [1, 2]
        assert progress == sorted(progress)
        assert progress[-1] == 2

    asyncio.run(run())


def test_without_reference_first_image_becomes_anchor(tmp_path):
    async def run():
        first_completed = False

        async def render(item, reference):
            nonlocal first_completed
            index, _ = item
            if index == 1:
                assert reference is None
                await asyncio.sleep(0)
                first_completed = True
            else:
                assert first_completed
                assert reference == b"first image"
            path = tmp_path / str(index)
            path.write_bytes(b"first image")
            return index, path, "prompt"

        result = await render_diary_panels(panels(3), render, accept, lambda path: None)
        assert [r[0] for r in result] == [1, 2, 3]

    asyncio.run(run())


def test_parallel_requests_are_bounded(tmp_path):
    async def run():
        four_started = asyncio.Event()
        release = asyncio.Event()
        active = maximum = 0
        started = []

        async def render(item, reference):
            nonlocal active, maximum
            active += 1
            maximum = max(maximum, active)
            started.append(item[0])
            if active == 4:
                four_started.set()
            try:
                await release.wait()
                return item[0], tmp_path / str(item[0]), "prompt"
            finally:
                active -= 1

        task = asyncio.create_task(render_diary_panels(panels(5), render, accept, lambda path: None, b"identity"))
        await asyncio.wait_for(four_started.wait(), 2)
        assert len(started) == 4
        release.set()
        assert len(await task) == 5
        assert maximum == 4

    asyncio.run(run())


@pytest.mark.parametrize("stop", ["failure", "progress", "cancel"])
def test_failure_stop_and_cancel_reap_tasks_and_discard_outputs(tmp_path, stop):
    async def run():
        success = asyncio.Event()
        blocked = asyncio.Event()
        cancel_requested = asyncio.Event()
        finished = []
        discarded = []

        async def render(item, reference):
            index, _ = item
            try:
                if index == 1:
                    await blocked.wait()
                    success.set()
                    return index, tmp_path / "fresh", "prompt"
                blocked.set()
                await success.wait()
                if stop == "failure":
                    raise RuntimeError("provider failed")
                await cancel_requested.wait()
            finally:
                finished.append(index)

        async def report(n, total):
            if stop == "progress":
                return False
            if stop == "cancel":
                cancel_requested.set()
                raise asyncio.CancelledError()
            return True

        error = {"failure": RuntimeError, "progress": PanelRenderingStopped, "cancel": asyncio.CancelledError}[stop]
        with pytest.raises(error):
            await asyncio.wait_for(render_diary_panels(panels(2), render, report, discarded.append, b"identity"), 2)
        assert sorted(finished) == [1, 2]
        assert discarded == [tmp_path / "fresh"]

    asyncio.run(run())


def test_single_image_and_empty_storyboard(tmp_path):
    async def run():
        async def render(item, reference):
            return item[0], tmp_path / "not-read-for-single-image", "prompt"

        result = await render_diary_panels(panels(1), render, accept, lambda path: None)
        assert len(result) == 1
        with pytest.raises(ValueError):
            await render_diary_panels([], render, accept, lambda path: None)

    asyncio.run(run())


def test_external_cancellation_reaps_inflight_render(tmp_path):
    async def run():
        rendering = asyncio.Event()
        reported = asyncio.Event()
        finished = []
        discarded = []

        async def render(item, reference):
            if item[0] == 1:
                await rendering.wait()
                return 1, tmp_path / "fresh", "prompt"
            rendering.set()
            try:
                await asyncio.Event().wait()
            finally:
                finished.append(2)

        async def report(n, total):
            reported.set()
            return True

        task = asyncio.create_task(render_diary_panels(panels(2), render, report, discarded.append, b"identity"))
        await asyncio.wait_for(reported.wait(), 2)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert finished == [2]
        assert discarded == [tmp_path / "fresh"]

    asyncio.run(run())


def test_image_processing_leaves_event_loop_responsive():
    async def run():
        loop = asyncio.get_running_loop()
        entered = asyncio.Event()
        release = threading.Event()
        saved = []

        class Provider:
            async def generate(self, *args, **kwargs):
                return b"provider output"

        class Storage:
            def save_bytes(self, value, **kwargs):
                saved.append(value)
                return "saved.png"

        service = ImageGenService(provider=Provider(), storage=Storage())

        def fit(value, ratio):
            loop.call_soon_threadsafe(entered.set)
            assert release.wait(2), "image processing blocked event loop"
            return b"processed output"

        service._fit_without_crop = fit
        task = asyncio.create_task(service.generate_panel_image(panels(1)[0], CharacterConfig()))
        try:
            await asyncio.wait_for(entered.wait(), 2)
        finally:
            release.set()
        await task
        assert saved == [b"processed output"]

    asyncio.run(run())


def test_cancellation_during_image_processing_never_saves_late_output():
    async def run():
        loop = asyncio.get_running_loop()
        entered = asyncio.Event()
        exited = asyncio.Event()
        release = threading.Event()
        saved = []

        class Provider:
            async def generate(self, *args, **kwargs):
                return b"provider output"

        class Storage:
            def save_bytes(self, value, **kwargs):
                saved.append(value)
                return "saved.png"

        service = ImageGenService(provider=Provider(), storage=Storage())

        def fit(value, ratio):
            loop.call_soon_threadsafe(entered.set)
            try:
                assert release.wait(2)
                return b"processed output"
            finally:
                loop.call_soon_threadsafe(exited.set)

        service._fit_without_crop = fit
        task = asyncio.create_task(service.generate_panel_image(panels(1)[0], CharacterConfig()))
        try:
            await asyncio.wait_for(entered.wait(), 2)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task
        finally:
            release.set()
        await asyncio.wait_for(exited.wait(), 2)
        assert saved == []

    asyncio.run(run())
