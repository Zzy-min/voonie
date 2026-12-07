"""Bound the complete wire body before FastAPI's multipart/spooling layer."""
import asyncio
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send


class HardwareBodyLimit:
    def __init__(self, app: ASGIApp, *, path: str, max_bytes: int):
        self.app = app
        self.path = path
        self.max_bytes = max_bytes
        # Bound aggregate buffered/spooled memory for this upload endpoint.
        self.slots = asyncio.Semaphore(4)

    async def reject(self, scope: Scope, receive: Receive, send: Send, status: int) -> None:
        message = "录音请求过大" if status == 413 else "录音上传超时，请稍后重试"
        response = JSONResponse({"error": {"code": "audio_too_large" if status == 413 else "upload_timeout", "message": message}}, status_code=status)
        await response(scope, receive, send)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] != "POST" or scope["path"].rstrip("/") != self.path:
            await self.app(scope, receive, send); return
        headers = dict(scope.get("headers", []))
        try:
            length = int(headers.get(b"content-length", b"0"))
        except ValueError:
            length = self.max_bytes + 1
        if length < 0 or length > self.max_bytes:
            await self.reject(scope, receive, send, 413); return
        try:
            async with asyncio.timeout(90):
                async with self.slots:
                    body = bytearray()
                    while True:
                        message = await receive()
                        if message["type"] == "http.disconnect": return
                        chunk = message.get("body", b"")
                        if len(body) + len(chunk) > self.max_bytes:
                            await self.reject(scope, receive, send, 413); return
                        body.extend(chunk)
                        if not message.get("more_body", False): break
                    delivered = False
                    async def replay() -> dict:
                        nonlocal delivered
                        if not delivered:
                            delivered = True
                            return {"type": "http.request", "body": bytes(body), "more_body": False}
                        return await receive()
                    await self.app(scope, replay, send)
        except TimeoutError:
            await self.reject(scope, receive, send, 408)
