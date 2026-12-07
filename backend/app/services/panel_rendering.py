"""Schedule diary illustrations while preserving their identity reference."""
import asyncio
import logging
from collections.abc import Awaitable, Callable
from pathlib import Path

from voonie.backend.app.models.schemas import ComicPanel

RenderResult = tuple[int, Path, str]


class PanelRenderingStopped(Exception):
    """The owning job stopped accepting progress updates."""


async def render_diary_panels(
    panels: list[ComicPanel],
    render: Callable[[tuple[int, ComicPanel], bytes | None], Awaitable[RenderResult]],
    progress: Callable[[int, int], Awaitable[bool]],
    discard: Callable[[Path], None],
    reference: bytes | None = None,
) -> list[RenderResult]:
    if not panels:
        raise ValueError("A diary requires at least one illustration")
    # Existing generation already admitted at most four renders after its first
    # anchor. Reuse that ceiling rather than adding unbounded image requests.
    slots = asyncio.Semaphore(4)
    outputs: list[RenderResult] = []
    tasks: list[asyncio.Task] = []

    async def render_one(item, identity):
        async with slots:
            result = await render(item, identity)
            outputs.append(result)
            return result

    async def report():
        if not await progress(len(outputs), len(panels)):
            raise PanelRenderingStopped()

    try:
        indexed = list(enumerate(panels, start=1))
        if not reference:
            first = await render_one(indexed[0], None)
            await report()
            if len(indexed) == 1:
                return outputs
            reference = await asyncio.to_thread(first[1].read_bytes)
            indexed = indexed[1:]
        # An existing reference is sufficient for every image; no first-image
        # dependency is necessary in that case.
        tasks = [asyncio.create_task(render_one(item, reference)) for item in indexed]
        for completed in asyncio.as_completed(tasks):
            await completed
            await report()
        return sorted(outputs, key=lambda item: item[0])
    except BaseException:
        for task in tasks:
            if not task.done():
                task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        # Only freshly generated outputs belong to this invocation. Never touch
        # the supplied identity/reference or an existing diary's media.
        for _, path, _ in outputs:
            try:
                discard(path)
            except Exception as error:
                logging.getLogger("uvicorn.error").warning("panel_discard_failed type=%s", type(error).__name__)
        raise
