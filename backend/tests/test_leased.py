import asyncio
import importlib.util
import io
from pathlib import Path
import time

import pytest
from PIL import Image

from voonie.backend.tests.test_entries import entries_client, auth_headers, wav_bytes
from voonie.backend.app.services.panel_channel import Channel


@pytest.mark.parametrize("headers", [{"Prefer":"respond-async"},{"X-Voling-Async":"1"}])
def test_deferred_voice(entries_client,headers,monkeypatch):
    c,media=entries_client
    monkeypatch.setenv("VOLING_ASYNC_SECONDS","0")
    h=auth_headers(c,"deferred-device")
    def submit():
        return c.post("/api/v1/entries/voice", headers=h|headers|{"Idempotency-Key":"async-test"},
            files={"audio_file":("voice.wav",wav_bytes(),"audio/wav")},
            data={"local_id":"async-test","entry_date":"2026-08-27T10:00:00Z","timezone":"UTC"})
    r=submit()
    assert r.status_code==202 and r.json()["status"]=="processing",r.text
    url=r.headers["Location"]
    for _ in range(100):
        result=c.get(url,headers=h).json()
        if result["status"]!="processing":
            break
        time.sleep(.03)
    assert result["status"]=="draft" and result["redacted_text"]
    assert not list(media.glob("voice_*"))
    assert submit().json()["id"]==result["id"]
    assert c.get(url,headers=auth_headers(c,"another-device")).status_code==404


def test_beijing_claim_and_receipt():
    spec=importlib.util.spec_from_file_location("worker",Path(__file__).resolve().parents[2]/"deploy/voling-compute/worker.py")
    worker=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(worker)
    async def scenario():
        channel=Channel("t"*32)
        count=[]
        async def reserve():
            count.append(1)
        class Fake:
            async def generate(self,*args,**kwargs):
                b=io.BytesIO()
                Image.new("RGB",(16,16)).save(b,"PNG")
                return b.getvalue()
        async def send(action,**msg):
            return await channel.request({"action":action,**msg})
        item={"kind":"fake","seed":1,"prompt":"synthetic","refs":[""]}
        future=asyncio.create_task(channel.offer(item,reserve))
        await asyncio.sleep(0)
        job=await send("claim")
        assert not await send("claim")
        assert not (await send("start",id=job["id"],lease="wrong"))["ok"]
        await worker.process(job,{"fake":Fake()},send)
        raw=await future
        assert count==[1] and raw.startswith(bytes.fromhex("89504e47"))
        assert (await send("complete",id=job["id"],lease=job["lease"],sha=worker.digest(raw)))["ok"]
        assert not channel.tasks
        future=asyncio.create_task(channel.offer(item,reserve))
        await asyncio.sleep(0)
        job=await send("claim")
        await send("fail",id=job["id"],lease=job["lease"])
        assert await future is None
        future=asyncio.create_task(channel.offer(item,reserve))
        await asyncio.sleep(0)
        job=await send("claim")
        await asyncio.sleep(.1)
        token={"id":job["id"],"lease":job["lease"]}
        assert (await send("start",**token))["ok"]
        assert (await send("heartbeat",**token))["ok"]
        assert not (await send("complete",**token,data="YQ==",sha="invalid"))["ok"]
        await send("fail",**token)
        with pytest.raises(RuntimeError):
            await future
    asyncio.run(scenario())

