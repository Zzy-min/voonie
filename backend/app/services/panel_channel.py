"""Single Seoul coordinator. Private Unix socket carried by an SSH Unix forward."""
import asyncio
import base64
import hashlib
import hmac
import io
import json
import os
import secrets
import struct
import time
from pathlib import Path

from PIL import Image
from voonie.backend.app.providers.guard import before_paid, reserve, circuits

MAX = 12 << 20


def digest(data):
    return hashlib.sha256(data).hexdigest()


async def read_frame(reader):
    size, = struct.unpack("!I",await reader.readexactly(4))
    if not 0 < size <= MAX:
        raise ValueError
    return json.loads(await reader.readexactly(size))


async def write_frame(writer, obj):
    data = json.dumps(obj, ensure_ascii=False).encode()
    if len(data)>MAX:
        raise ValueError
    writer.write(struct.pack("!I",len(data))+data)
    await writer.drain()


def validate(data):
    with Image.open(io.BytesIO(data),formats=("JPEG","PNG","WEBP")) as im:
        if im.width * im.height > 12000000:
            raise ValueError
        im.verify()


class Channel:
    def __init__(self, token, percent=10):
        if len(token)<32 or not 0<=percent<=100:
            raise ValueError("invalid worker configuration")
        self.token = token
        self.percent = percent
        self.tasks = {}
        self.receipts = {}
        self.loop = asyncio.get_running_loop()
        self.slots = asyncio.Semaphore(8)

    async def serve(self, path):
        parent = Path(path).parent
        if parent.stat().st_mode & 0o077 or parent.stat().st_uid != os.getuid():
            raise PermissionError("private worker directory required")
        return await asyncio.start_unix_server(self.handle,path=path,backlog=12)

    async def handle(self, reader, writer):
        try:
            async with asyncio.timeout(12), self.slots:
                if not hmac.compare_digest(await reader.readexactly(32),hashlib.sha256(self.token.encode()).digest()):
                    return
                await write_frame(writer,await self.request(await read_frame(reader)))
        except Exception:
            pass
        finally:
            writer.close()

    async def request(self, msg):
        now = time.monotonic()
        self.receipts = {k:r for k,r in self.receipts.items() if r[0]>now}
        action = msg["action"]
        if action=="claim":
            for key,item in self.tasks.items():
                if item["phase"]=="waiting" and item["deadline"]>now:
                    item.update(phase="leased",lease=secrets.token_hex(24),deadline=now+15)
                    return {"id":key,"lease":item["lease"],"payload":item["payload"]}
            return {}
        key, lease = msg["id"],msg["lease"]
        if action=="complete" and (key,lease) in self.receipts:
            return {"ok":self.receipts[key,lease][1]==msg["sha"]}
        item = self.tasks.get(key)
        if not item or item["deadline"]<=now or item.get("lease")!=lease or item["future"].done():
            return {"ok":False}
        phase = item["phase"]
        if action=="start" and phase=="leased":
            if not item.get("approved"):
                return {"pending":True}
            item.update(phase="running",deadline=now+30)
        elif action=="heartbeat" and phase=="running":
            item["deadline"]=now+30
        elif action=="complete" and phase=="running":
            data = base64.b64decode(msg["data"],validate=True)
            if digest(data)!=msg["sha"]:
                return {"ok":False}
            await asyncio.to_thread(validate,data)
            if item["future"].done() or item["deadline"]<=time.monotonic():
                return {"ok":False}
            self.receipts[key,lease]=(now+300,msg["sha"])
            item["future"].set_result(data)
        elif action=="fail":
            if phase=="running":
                item["future"].set_exception(RuntimeError("remote result uncertain"))
            else:
                item["future"].set_result(None)
        else:
            return {"ok":False}
        return {"ok":True}

    async def offer(self, payload, billed):
        if len(self.tasks)>=6:
            return None
        key=secrets.token_hex(16)
        future=self.loop.create_future()
        item={"phase":"waiting","deadline":time.monotonic()+2,"payload":payload,"future":future}
        self.tasks[key]=item
        end=time.monotonic()+120
        try:
            while not future.done():
                if min(end,item["deadline"])<=time.monotonic():
                    if item["phase"]=="running":
                        raise RuntimeError("remote payment status uncertain")
                    return None
                if item["phase"]=="leased" and not item.get("reserved"):
                    item["reserved"]=True
                    try:
                        await billed()
                    except BaseException:
                        item["phase"]="blocked"
                        raise
                    item["approved"]=True
                await asyncio.wait([future],timeout=.05)
            return future.result()
        finally:
            self.tasks.pop(key,None)
            future.cancel()

    async def generate(self, provider, prompt, options):
        kind = {"ArkImageProvider":"ark","DashScopeImageProvider":"dashscope"}.get(type(provider).__name__)
        if not kind or secrets.randbelow(100)>=self.percent:
            return None
        refs = [options.get("ref_image"),*(options.get("ref_images") or [])]
        if sum(len(x or b"") for x in refs)>6<<20:
            return None
        payload={"kind":kind,"prompt":prompt,"seed":options.get("seed"),
                 "refs":[base64.b64encode(x).decode() if x else "" for x in refs]}
        caller=asyncio.get_running_loop()
        mark=before_paid.get()
        if not mark:
            return None
        async def billed():
            if caller is self.loop:
                await mark(True)
            else:
                await asyncio.wrap_future(asyncio.run_coroutine_threadsafe(mark(True),caller))
            reserve(int(time.time()))
        gate=circuits[kind]
        if not gate.slots.acquire(False):
            return None
        try:
            if gate.until>time.monotonic():
                return None
            request=self.offer(payload,billed)
            if caller is self.loop:
                return await request
            return await asyncio.wrap_future(asyncio.run_coroutine_threadsafe(request,self.loop))
        finally:
            gate.slots.release()

