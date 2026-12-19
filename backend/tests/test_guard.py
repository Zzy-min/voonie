import asyncio
import sys
import httpx
import pytest
from voonie.backend.app.core.config import Settings
from voonie.backend.app.providers import guard
from voonie.backend.app.providers._http import request_with_retry
from voonie.backend.app.services.burst import Compute


def test_ssh_threshold_half_open():
    async def exercise():
        node = Compute(Settings())
        node.enabled = True
        node.threshold = 2
        node.command = [sys.executable, "-c", "pass"]
        assert await node.remote(b"A", b"ab") is None and node.until == 0
        assert await node.remote(b"A", b"ab") is None and node.until > 0
        node.command = [sys.executable, "-c", "import sys,hashlib; d=sys.stdin.buffer.read(); h=lambda b:hashlib.sha256(b).digest(); sys.stdout.buffer.write(h(d)+h(d[1:])+d[1:])"]
        assert await node.remote(b"A", b"ab") is None
        node.until = .01
        assert await node.remote(b"A", b"ab") == b"ab"
        assert node.failures == node.until == 0
    asyncio.run(exercise())


def test_paid_budget_and_no_resend(tmp_path, monkeypatch):
    monkeypatch.setenv("VOLING_PAID_HOUR","3")
    monkeypatch.setenv("VOLING_PAID_DAY","2")
    monkeypatch.setenv("VOLING_BUDGET_DB",str(tmp_path/"counts.db"))
    monkeypatch.setitem(guard.circuits,"ark",guard.Circuit(1))
    sent = []
    def handle(request):
        sent.append(1)
        if len(sent)==1:
            raise httpx.ReadTimeout("test")
        return httpx.Response(429)
    async def exercise():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
            for exc in [httpx.ReadTimeout,httpx.HTTPStatusError,guard.ApiError]:
                with pytest.raises(exc) as error:
                    await request_with_retry(client,"POST","https://test.invalid",provider="ark")
            assert error.value.status_code == 503 and len(sent)==2
    asyncio.run(exercise())


def test_provider_isolation():
    async def exercise():
        async with httpx.AsyncClient(transport=httpx.MockTransport(lambda r:httpx.Response(429))) as client:
            c=guard.Circuit(1,threshold=1)
            await c.send(client,"https://test.invalid")
            with pytest.raises(guard.ApiError):
                await c.send(client,"https://test.invalid")
            assert (await guard.Circuit(1).send(client,"https://test.invalid")).status_code==429
    asyncio.run(exercise())

