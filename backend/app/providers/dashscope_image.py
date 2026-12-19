"""Qwen image adapter with bounded requests and private inline references."""
import asyncio
import io
import re
from urllib.parse import urlsplit

import httpx
from voonie.backend.app.providers.guard import circuits
from PIL import Image, ImageOps

from voonie.backend.app.core.config import Settings
from voonie.backend.app.providers.image import ImagePromptRejectedError, image_data_url


def _compact_reference(data: bytes) -> str:
    if len(data) > 10 * 1024 * 1024:
        raise ValueError("Image reference is too large")
    with Image.open(io.BytesIO(data)) as source:
        source = ImageOps.exif_transpose(source)
        source.thumbnail((1024, 1024))
        rgba = source.convert("RGBA")
        image = Image.new("RGB", rgba.size, "white")
        image.paste(rgba, mask=rgba.getchannel("A"))
        output = io.BytesIO()
        image.save(output, format="JPEG", quality=85)
    return image_data_url(output.getvalue())


def _result_url(value: str) -> str:
    url = urlsplit(value)
    if (url.scheme != "https" or url.username or url.password
            or url.port not in (None, 443)
            or not re.fullmatch(r"[a-z0-9-]+\.oss-[a-z0-9-]+\.aliyuncs\.com", url.hostname or "")):
        raise ValueError("Unexpected image result destination")
    return value


class DashScopeImageProvider:
    scene_prompt_required = True

    def __init__(self, settings: Settings, client: httpx.AsyncClient | None = None) -> None:
        self.settings = settings
        self.client = client

    async def generate(self, prompt: str, *, ref_image: bytes | None,
                       seed: int | None, ref_images: list[bytes] | None = None) -> bytes:
        references = ([ref_image] if ref_image is not None else []) + (ref_images or [])
        if len(references) > 10:
            raise ValueError("Qwen image generation supports up to ten references")
        async with asyncio.timeout(90):
            content = [{"image": await asyncio.to_thread(_compact_reference, ref)} for ref in references]
            content.append({"text": prompt})
            parameters: dict[str, object] = {
                "size": "2048*1536", "n": 1, "prompt_extend": True,
                "enable_thinking": True, "watermark": False,
            }
            if seed is not None:
                parameters["seed"] = seed % 2147483648
            workspace = self.settings.DASHSCOPE_IMAGE_WORKSPACE_ID or self.settings.DASHSCOPE_WORKSPACE_ID
            host = f"{workspace}.cn-beijing.maas.aliyuncs.com" if workspace else "dashscope.aliyuncs.com"
            payload = {"model": self.settings.DASHSCOPE_IMAGE_MODEL,
                       "input": {"messages": [{"role": "user", "content": content}]},
                       "parameters": parameters}

            async def execute(client: httpx.AsyncClient) -> bytes:
                # A paid POST is issued exactly once, even on transport failure.
                response = await circuits["dashscope"].send(client,
                    f"https://{host}/api/v1/services/aigc/multimodal-generation/generation",
                    headers={"Authorization": f"Bearer {self.settings.DASHSCOPE_API_KEY}"},
                    json=payload, follow_redirects=False,
                )
                if response.status_code == 400:
                    body = response.json()
                    if isinstance(body, dict) and body.get("code") == "DataInspectionFailed":
                        raise ImagePromptRejectedError("image_prompt_rejected")
                response.raise_for_status()
                items = response.json()["output"]["choices"][0]["message"]["content"]
                urls = [item["image"] for item in items if "image" in item]
                if len(urls) != 1:
                    raise ValueError("Expected exactly one generated image")
                # Download without forwarding the provider credential or following redirects.
                image_response = await client.get(_result_url(urls[0]), follow_redirects=False)
                image_response.raise_for_status()
                return image_response.content

            if self.client is not None:
                return await execute(self.client)
            async with httpx.AsyncClient(timeout=httpx.Timeout(80, connect=10)) as client:
                return await execute(client)
