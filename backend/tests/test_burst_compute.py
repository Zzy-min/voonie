import asyncio
import io
import sys
from types import SimpleNamespace

import pytest
from PIL import Image
from voonie.backend.app.services.burst import Gate, Compute, transcribe
from voonie.backend.app.core.exceptions import ApiError
from voonie.backend.app.services.storage_service import StorageService
from voonie.backend.app.core.config import Settings
from voonie.backend.tests.test_jobs import jobs_client, auth_headers


def test_fair_and_cancel():
    async def run():
        g=Gate("x",1,4,1,8)
        order=[]
        async def work(user,i):
            async with g.take(user,1,i):
                order.append(i)
        async with g.take("first",4):
            tasks=[asyncio.create_task(work(u,i)) for i,u in enumerate("aaab")]
            await asyncio.sleep(0)
            with pytest.raises(ApiError):
                await work("full",5)
            g.discard(1)
            await asyncio.sleep(0)
            assert g.waiting==3
        await asyncio.gather(*tasks,return_exceptions=True)
        assert order==[0,3,2] and (g.active,g.waiting,g.size)==(0,0,0)
        g.seconds=.01
        async with g.take("first"):
            with pytest.raises(ApiError):
                await work("timeout",10)
        assert not g.ids and not g.users
    asyncio.run(run())


def test_voice_capacity_and_disconnect():
    async def run():
        node=Compute(Settings(DASHSCOPE_ASR_MAX_PENDING=3))
        latch=asyncio.Event()
        async def recognize(buf,filename):
            await latch.wait()
            return "ok"
        app=SimpleNamespace(state=SimpleNamespace(compute=node,asr_service=SimpleNamespace(transcribe=recognize)))
        tasks=[asyncio.create_task(transcribe(app,i,b"x","a")) for i in range(10)]
        await asyncio.sleep(.01)
        assert (node.voice.active,node.voice.waiting)==(3,6)
        tasks[5].cancel()
        tasks[0].cancel()
        latch.set()
        values=await asyncio.gather(*tasks,return_exceptions=True)
        assert values.count("ok")==7 and values[-1].code=="asr_busy"
        assert not node.voice.size and not node.voice.active
    asyncio.run(run())


def test_remote_down_cold_cache(tmp_path):
    async def run():
        cfg=Settings(TEMP_MEDIA_DIR=tmp_path)
        node=Compute(cfg)
        node.enabled=True
        node.threshold=1
        node.command=[sys.executable,"-c","print('bad')"]
        path=tmp_path/"sample.png"
        Image.new("RGB",(800,640)).save(path)
        storage=StorageService(cfg)
        buf,other=await asyncio.gather(node.thumbnail(storage,path,"u"),node.thumbnail(storage,path,"v"))
        assert buf==other
        assert Image.open(io.BytesIO(buf)).size==(480,384)
        await node.remote(b"A", b"abc")
        assert node.until>0 and await node.decode(b"abc") is None
        assert await node.thumbnail(storage,path,"u")==buf
    asyncio.run(run())


def test_comic_rejection_no_charge(jobs_client):
    c=jobs_client
    h=auth_headers(c,"burst-capacity-test")
    gate=c.app.state.compute.comic
    gate.active=gate.count
    gate.waiting=gate.maximum
    r=c.post("/api/v1/jobs/comic",headers=h,json={"text":"今天在公园散步。"})
    assert r.status_code==503 and r.headers["retry-after"]=="3"
    gate.active=gate.waiting=0
    for i in range(2):
        r=c.post("/api/v1/jobs/comic",headers=h,json={"text":"今天在公园散步。"})
        assert r.status_code==202

def test_rpc_hang_circuit_opens():
    async def run():
        node=Compute(Settings())
        node.enabled=True
        node.threshold=1
        node.rpc_timeout=.15
        node.command=[sys.executable,"-c","import time;time.sleep(60)"]
        assert await asyncio.wait_for(node.decode(b"abc"),2) is None
        assert node.until>0 and not node.audio.active
    asyncio.run(run())


def test_comic_queue_full_cancel_and_retry(jobs_client):
    import threading
    from voonie.backend.tests.test_jobs import ImageGenService,MockImageProvider
    c=jobs_client
    state=c.app.state
    block=threading.Event()
    class Slow:
        async def generate(self,prompt,*,ref_image,seed):
            assert block.wait(25)
            return await MockImageProvider().generate(prompt,ref_image=ref_image,seed=seed)
    state.image_service=ImageGenService(provider=Slow(),app_settings=state.settings,storage=state.storage)
    gate=state.compute.comic
    hs=[auth_headers(c,f"bounded-test-{i:03d}") | {"Idempotency-Key":f"capacity-{i}"} for i in range(gate.count+gate.maximum+1)]
    def emit(h):
        return c.post("/api/v1/jobs/comic",headers=h,json={"text":"今天在公园散步。"})
    try:
        result=[emit(h) for h in hs]
        assert all(r.status_code==202 for r in result[:-1])
        assert result[-1].status_code==503
        key=result[-2].json()["job_id"]
        assert emit(hs[-2]).json()["job_id"]==key
        assert c.post(f"/api/v1/jobs/{key}/cancel",headers=hs[-2]).status_code==200
        assert emit(hs[-1]).status_code==202
    finally:
        block.set()


