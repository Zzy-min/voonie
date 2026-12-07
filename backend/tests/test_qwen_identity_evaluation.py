import asyncio
import io
import json

from PIL import Image
import pytest

from voonie.deploy.evaluate_qwen_identity_20261019 import evaluate


def test_four_calls_only_portrait_is_used_as_reference_and_rerun_blocked(tmp_path):
    buffer = io.BytesIO()
    Image.new("RGB", (16, 16), "white").save(buffer, "PNG")
    data = buffer.getvalue()
    calls = []
    async def generate(prompt, **kwargs):
        calls.append(kwargs)
        return data
    root = tmp_path / "evaluation"
    results = asyncio.run(evaluate(root, generate))
    assert len(results) == len(calls) == 4
    assert [c["ref_image"] for c in calls] == [None, data, data, None]
    assert sum(r["reserved_cents"] for r in results) == 40
    with pytest.raises(FileExistsError):
        asyncio.run(evaluate(root, generate))
    assert len(calls) == 4


def test_failed_paid_call_is_reserved_and_stops_without_retry(tmp_path):
    calls = []
    async def generate(prompt, **kwargs):
        calls.append(kwargs)
        raise TimeoutError("synthetic failure")
    root = tmp_path / "failed"
    results = asyncio.run(evaluate(root, generate))
    assert len(calls) == len(results) == 1
    assert results[0]["error_class"] == "TimeoutError"
    assert json.loads((root / "identity.reserved.json").read_text())["reserved_cents"] == 10
