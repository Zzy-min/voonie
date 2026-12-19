"""Run on Beijing with a private SSH-forwarded Unix socket. No SQL connection."""
import asyncio
import base64
import hashlib
import os
import signal
from voonie.backend.app.core.config import Settings
from voonie.backend.app.providers.image import ArkImageProvider
from voonie.backend.app.providers.dashscope_image import DashScopeImageProvider
from voonie.backend.app.services.panel_channel import read_frame, write_frame, digest


async def rpc(action, **fields):
    async with asyncio.timeout(10):
        reader,writer=await asyncio.open_unix_connection(os.environ["VOLING_WORKER_SOCKET"])
        try:
            writer.write(hashlib.sha256(os.environ["VOLING_WORKER_TOKEN"].encode()).digest())
            await write_frame(writer,dict(action=action,**fields))
            return await read_frame(reader)
        finally:
            writer.close()


async def process(job, providers, send=rpc):
    auth={"id":job["id"],"lease":job["lease"]}
    payload=job["payload"]
    async def beat():
        while True:
            await asyncio.sleep(8)
            if not (await send("heartbeat",**auth)).get("ok"):
                raise RuntimeError("expired")
    try:
        async with asyncio.timeout(105):
            provider=providers[payload["kind"]]
            refs=[base64.b64decode(s,validate=True) if s else None for s in payload["refs"]]
            while True:
                reply=await send("start",**auth)
                if reply.get("ok"):
                    break
                if not reply.get("pending"):
                    return
                await asyncio.sleep(.1)
            heartbeat=asyncio.create_task(beat())
            call=asyncio.create_task(provider.generate(payload["prompt"],ref_image=refs[0],
                    seed=payload["seed"],ref_images=refs[1:]))
            try:
                await asyncio.wait([call,heartbeat],return_when=asyncio.FIRST_COMPLETED)
                if heartbeat.done():
                    await heartbeat
                raw=await call
                for attempt in range(2):
                    try:
                        response=await send("complete",**auth,data=base64.b64encode(raw).decode(),sha=digest(raw))
                        if response.get("ok"):
                            return
                    except (OSError,TimeoutError,asyncio.IncompleteReadError):
                        if attempt:
                            raise
            finally:
                for task in (heartbeat,call):
                    task.cancel()
                await asyncio.gather(heartbeat,call,return_exceptions=True)
    except Exception:
        pass
    await send("fail",**auth)


async def main():
    if len(os.environ["VOLING_WORKER_TOKEN"])<32:
        raise ValueError("worker token too short")
    if os.getenv("VOLING_WORKER_PAID")!="1":
        raise RuntimeError("paid worker disabled")
    cfg=Settings(_env_file=None)
    providers={}
    if cfg.DASHSCOPE_API_KEY:
        providers["dashscope"]=DashScopeImageProvider(cfg)
    if cfg.ARK_API_KEY:
        providers["ark"]=ArkImageProvider(cfg)
    if not providers:
        raise RuntimeError("missing worker provider")
    stop=asyncio.Event()
    for sig in (signal.SIGTERM,signal.SIGINT):
        asyncio.get_running_loop().add_signal_handler(sig,stop.set)
    async def loop():
        while not stop.is_set():
            try:
                job=await rpc("claim")
                if job:
                    await process(job,providers)
                    del job
                    continue
            except Exception:
                await asyncio.sleep(1)
            await asyncio.sleep(.4)
    await asyncio.gather(*(loop() for _ in range(max(1,min(6,int(os.getenv("VOLING_WORKERS","2")))))))


if __name__=="__main__":
    asyncio.run(main())

