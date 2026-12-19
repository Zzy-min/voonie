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


def test_deferred_voice_full_then_queued(entries_client):
    client, media = entries_client
    gate = client.app.state.compute.voice
    headers = auth_headers(client, "voice-full-device") | {
        "Prefer": "respond-async", "Idempotency-Key": "full-voice",
    }

    def submit():
        return client.post("/api/v1/entries/voice", headers=headers,
            files={"audio_file": ("voice.wav", wav_bytes(), "audio/wav")},
            data={"local_id": "full-voice", "entry_date": "2026-08-27T10:00:00Z", "timezone": "UTC"})

    tickets = [client.portal.call(gate.reserve, str(i)) for i in range(gate.count + gate.maximum)]
    result = submit()
    assert result.status_code == 503 and result.headers["Retry-After"]
    assert client.app.state.status_window.snapshot()["busy_503_ratio"] > 0
    assert not list(media.glob("voice_*"))
    client.portal.call(gate.release, tickets.pop())
    accepted = submit()
    assert accepted.status_code == 202
    url = accepted.headers["Location"]
    assert submit().headers["Location"] == url
    assert client.get(url, headers=headers).json()["status"] == "processing"
    assert len(list(media.glob("voice_*"))) == 1
    for ticket in tickets:
        client.portal.call(gate.release, ticket)
    for _ in range(100):
        entry = client.get(url, headers=headers).json()
        if entry["status"] != "processing" and not list(media.glob("voice_*")):
            break
        time.sleep(.03)
    assert entry["status"] == "draft" and entry["redacted_text"]
    assert gate.active == gate.waiting == gate.size == 0
    assert not list(media.glob("voice_*"))


@pytest.mark.parametrize("replace", [True, False])
def test_lease_loss_fences_writes_and_stops_worker(entries_client, monkeypatch, replace):
    from datetime import timedelta
    from sqlalchemy import select, update
    from voonie.backend.app.db.models import Job, User
    from voonie.backend.app.services import leases
    from voonie.backend.app.workers.comic_job import update_job

    client, _ = entries_client
    auth_headers(client, "lease-test-device")
    factory = client.app.state.db_session_factory
    monkeypatch.setattr(leases, "HEARTBEAT_SECONDS", .05)

    async def scenario():
        async with factory() as db:
            job = Job(user_id=await db.scalar(select(User.id)), type="comic")
            db.add(job)
            await db.commit()
            key = job.id

        stopped = asyncio.Event()

        async def execute(context, job_id):
            changes = ({"lease_id": "replacement"} if replace else
                       {"lease_until": leases.now() - timedelta(seconds=1)})
            async with factory() as db:
                await db.execute(update(Job).where(Job.id == key).values(**changes))
                await db.commit()
            for status in ("running", "failed", "done"):
                assert not await update_job(factory, job_id, lease_id=context["lease_id"],
                                            status=status, stage=status, progress=1)
            try:
                await asyncio.sleep(5)
            finally:
                stopped.set()

        with pytest.raises(RuntimeError, match="lease expired"):
            await asyncio.wait_for(leases.run_claimed({"session_factory": factory}, key, execute), 2)
        assert stopped.is_set()
        async with factory() as db:
            current = await db.get(Job, key)
            if replace:
                assert current.status == "running" and current.lease_id == "replacement"
            else:
                assert current.status == "failed" and current.error == "lease_lost"

    client.portal.call(scenario)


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

