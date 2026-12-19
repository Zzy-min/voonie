import asyncio
import base64
import io
import logging
import time
import uuid
from pathlib import Path
from typing import Any
from PIL import Image
from voonie.backend.app.core.config import Settings, settings
from voonie.backend.app.models.schemas import ComicPanel, CharacterConfig
from voonie.backend.app.providers.image import (
    ImagePromptRejectedError,
    ImageProvider,
    get_image_provider,
)
from voonie.backend.app.services.storage_service import StorageService, storage_service
from voonie.backend.app.services.prompt_builder import build_panel_prompt
from voonie.backend.app.services.identity_portrait_cache import IdentityPortraitCache, identity_spec

class ImageGenService:
    """连环画单格图像生成服务"""

    def __init__(
        self,
        provider: ImageProvider | None = None,
        app_settings: Settings = settings,
        storage: StorageService = storage_service,
    ) -> None:
        self.provider = provider or get_image_provider(app_settings)
        self.settings = app_settings
        self.storage = storage
        self.identity_cache = IdentityPortraitCache(ttl=min(3600, app_settings.TEMP_FILE_TTL_HOURS * 3600))

    async def identity_portrait(self, owner, character, bible, seed, style, version=None):
        if not getattr(self.provider, "identity_enabled", self.settings.DASHSCOPE_IDENTITY_ENABLED):
            raise RuntimeError("独立人物参考尚未启用")
        model = getattr(self.provider, "identity_model", self.settings.DASHSCOPE_IMAGE_MODEL)
        fingerprint, prompt = identity_spec(character, bible, seed, style,
                                             model, version)
        async def generate():
            return await self.provider.generate(prompt, ref_image=None, seed=seed)
        started = time.perf_counter()
        image, hit = await self.identity_cache.get(
            owner, fingerprint, generate, scope=version[0] if version else None,
        )
        logging.getLogger("uvicorn.error").info(
            "diary_identity_portrait_ms=%d cache_hit=%d",
            int((time.perf_counter() - started) * 1000), hit,
        )
        return image

    async def independent_identity(self, owner, character, bible, style, source_data):
        # Explicit user subject references retain priority; generated diary
        # scenes are never accepted by this method as identity assets.
        if character.visual_identity == "human":
            explicit = source_data.get("ref_image_b64")
            if explicit:
                return base64.b64decode(explicit.split(",", 1)[-1], validate=True)
            for reference in source_data.get("reference_inputs") or []:
                if reference["type"] in {"subject", "combined"}:
                    return base64.b64decode(reference["image_b64"], validate=True)
        return await self.identity_portrait(
            owner, character, bible, source_data.get("character_seed"), style,
            (source_data.get("character_id"), source_data.get("character_version")),
        )

    async def generate_panel_image(
        self,
        panel: ComicPanel,
        character: CharacterConfig,
        custom_style: str = None,
        ref_image: bytes | None = None,
        character_bible: dict[str, Any] | None = None,
        seed: int | None = None,
        aspect_ratio: str = "4:3",
        review_openid: str | None = None,
        ref_images: list[bytes] | None = None,
        reference_types: list[str] | None = None,
    ) -> tuple[Path, str]:
        style_prompt = custom_style or self.settings.STYLE_PRESETS.get(
            character.style_preset,
            self.settings.STYLE_PRESETS["chibi_manga"],
        )
        full_prompt = build_panel_prompt(
            panel,
            character,
            style_prompt,
            character_bible,
            use_ref=bool(ref_image),
            scene_first=bool(getattr(self.provider, "scene_prompt_required", False)),
        )
        reference_note = ""
        if ref_images:
            offset = 2 if ref_image else 1
            reference_note = "\nReference images are context, not extra protagonists. "
            if ref_image:
                reference_note += "Image 1 locks the established protagonist identity. "
            reference_note += "; ".join(
                f"Image {index + offset}: {kind} reference only"
                for index, kind in enumerate(reference_types or ["combined"] * len(ref_images))
            )
            reference_note += ". Follow the diary's species and actions; do not merge bodies or invent people."
        full_prompt += reference_note
        provider_options = {"ref_image": ref_image, "seed": seed}
        if ref_images:
            provider_options["ref_images"] = ref_images
        provider_started = time.perf_counter()
        attempts = 1
        try:
            channel = getattr(self, "channel", None)
            image_bytes = await channel.generate(self.provider, full_prompt, provider_options) if channel else None
            if image_bytes is None:
                image_bytes = await self.provider.generate(full_prompt, **provider_options)
        except ImagePromptRejectedError:
            attempts += 1
            full_prompt = build_panel_prompt(
                panel,
                character,
                style_prompt,
                character_bible,
                use_ref=bool(ref_image),
                abstract=True,
                scene_first=bool(getattr(self.provider, "scene_prompt_required", False)),
            )
            full_prompt += reference_note
            image_bytes = await self.provider.generate(full_prompt, **provider_options)
        logging.getLogger("uvicorn.error").info(
            "diary_image_provider_ms=%d prompt_attempts=%d",
            int((time.perf_counter() - provider_started) * 1000), attempts,
        )
        fit_started = time.perf_counter()
        thumb = None
        if hasattr(self.storage, "cache_thumbnail"):
            image_bytes, thumb = await asyncio.to_thread(self._fit_without_crop, image_bytes, aspect_ratio, True)
        else:
            image_bytes = await asyncio.to_thread(self._fit_without_crop, image_bytes, aspect_ratio)
        logging.getLogger("uvicorn.error").info("diary_image_fit_ms=%d", int((time.perf_counter() - fit_started) * 1000))
        # Generated output is subject to the image provider's own safeguards.
        # User-supplied images are handled separately at their upload endpoints.
        path = await asyncio.to_thread(self.storage.save_bytes, image_bytes, suffix=".png")
        if thumb is not None:
            await asyncio.to_thread(self.storage.cache_thumbnail, path, thumb)
        return path, full_prompt

    @staticmethod
    def _fit_without_crop(image_bytes: bytes, aspect_ratio: str, thumbnail=False):
        """Normalize output dimensions without removing any generated content."""
        sizes = {"1:1": (1024, 1024), "4:3": (1024, 768), "3:4": (768, 1024)}
        target = sizes.get(aspect_ratio, sizes["4:3"])
        with Image.open(io.BytesIO(image_bytes)) as source:
            image = source.convert("RGB")
            image.thumbnail(target, Image.Resampling.LANCZOS)
            canvas = Image.new("RGB", target, (255, 249, 241))
            left = (target[0] - image.width) // 2
            top = (target[1] - image.height) // 2
            canvas.paste(image, (left, top))
            output = io.BytesIO()
            canvas.save(output, format="PNG", compress_level=1)
            if thumbnail:
                return output.getvalue(), StorageService.encode_thumbnail(canvas)
            return output.getvalue()

image_gen_service = ImageGenService()
