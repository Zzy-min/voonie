import json
from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import AliasChoices, Field, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


BACKEND_DIR = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    APP_NAME: str = "Voonie Comic Voice Diary API"
    VERSION: str = "1.0.0"
    API_PREFIX: str = "/api/v1"

    DATABASE_URL: str = f"sqlite+aiosqlite:///{(BACKEND_DIR / 'voonie.db').as_posix()}"
    REDIS_URL: str = "redis://127.0.0.1:6379/0"
    JWT_SECRET: str = "development-only-change-me-before-production"
    JWT_ALGORITHM: str = "HS256"
    JWT_ISSUER: str = "voonie-api"
    JWT_AUDIENCE: str = "voonie-app"
    ACCESS_TOKEN_MINUTES: int = 30
    REFRESH_TOKEN_DAYS: int = 30
    CORS_ORIGINS: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: [
            "http://localhost:3000",
            "http://localhost:8080",
            "http://127.0.0.1:5173",
            "http://localhost:5173",
        ]
    )
    MEDIA_PUBLIC_BASE: str = ""
    MEMORY_OPT_IN_DEFAULT: bool = False
    COMMUNITY_ENABLED: bool = False
    CONTENT_REVIEW_ENABLED: bool = False
    IMAGE_CONTENT_REVIEW_ENABLED: bool = False
    WECHAT_CONTENT_REVIEW_ENABLED: bool = False
    HARDWARE_ENABLED: bool = False
    HARDWARE_SPEECH_ENABLED: bool = False
    HARDWARE_AUTO_COMIC_ENABLED: bool = False
    HARDWARE_TTS_MODEL: str = "qwen3-tts-flash"
    HARDWARE_TTS_VOICE: str = "Cherry"
    ARQ_INLINE: bool = True
    INLINE_JOB_CONCURRENCY: int = Field(default=2, ge=1, le=8)
    COMPAT_WAIT_SECONDS: float = 15.0
    TESTING: bool = False
    PRODUCTION: bool = False
    COOKIE_SECURE: bool = False
    # Accept both the canonical production names and the legacy MINI names
    # already used by earlier deployments. Canonical names take precedence.
    WECHAT_APP_ID: str = Field(
        default="",
        validation_alias=AliasChoices("WECHAT_APP_ID", "WECHAT_MINI_APPID"),
    )
    WECHAT_APP_SECRET: str = Field(
        default="",
        validation_alias=AliasChoices("WECHAT_APP_SECRET", "WECHAT_MINI_SECRET"),
    )
    WECHAT_LOGIN_TIMEOUT_SECONDS: float = 8.0
    WECHAT_DIARY_READY_TEMPLATE_ID: str = "yiKuT3wuhrHE9XNL9-dC_c4FBmQZIQG0mp-9cgqNaRk"
    REQUIRE_WECHAT_BINDING: bool = False

    BASE_DIR: Path = BACKEND_DIR
    TEMP_MEDIA_DIR: Path = BASE_DIR / "temp_media"
    TEMP_FILE_TTL_HOURS: int = 1
    MAX_AUDIO_BYTES: int = 16 * 1024 * 1024
    MAX_AUDIO_SECONDS: int = 600
    COMIC_HOURLY_LIMIT: int = 10
    CHAT_HOURLY_LIMIT: int = 60
    LOGIN_FAILED_HOURLY_LIMIT: int = 10
    # Compressed containers require ffprobe-style duration and audio-track validation.
    ALLOWED_AUDIO_TYPES: set[str] = {
        "audio/wav",
        "audio/x-wav",
        "audio/webm",
        "audio/mp4",
        "audio/m4a",
        "audio/x-m4a",
        "audio/aac",
        "audio/x-aac",
    }

    OPENAI_API_KEY: str = ""
    ASR_PROVIDER: Literal["auto", "local", "openai", "dashscope"] = "auto"
    DASHSCOPE_API_KEY: str = Field(default="", repr=False)
    DASHSCOPE_WORKSPACE_ID: str = Field(default="", pattern=r"^[A-Za-z0-9_-]*$")
    DASHSCOPE_ASR_MODEL: Literal["fun-asr-flash-2026-06-15"] = "fun-asr-flash-2026-06-15"
    DASHSCOPE_ASR_VOCABULARY_ID: str = ""
    DASHSCOPE_ASR_TIMEOUT_SECONDS: float = Field(default=90, ge=5, le=600)
    DASHSCOPE_ASR_MAX_PENDING: int = Field(default=2, ge=1, le=8)
    ALLOW_MOCK_ASR: bool = False
    LOCAL_ASR_ENABLED: bool = True
    LOCAL_ASR_MODEL: str = "small"
    LOCAL_ASR_LANGUAGE: str = "zh"
    LOCAL_ASR_INITIAL_PROMPT: str = "以下是普通话生活日记，请使用简体中文准确转录。"
    LOCAL_ASR_HOTWORDS: str = Field(default="", max_length=1000)
    LOCAL_ASR_DEVICE: str = "cpu"
    LOCAL_ASR_COMPUTE_TYPE: str = "int8"
    LOCAL_ASR_CPU_THREADS: int = Field(default=1, ge=1, le=32)
    LOCAL_ASR_MAX_PENDING: int = Field(default=2, ge=1, le=8)
    LOCAL_ASR_BEAM_SIZE: int = 5
    OPENAI_BASE_URL: str = "https://api.openai.com/v1"
    DEFAULT_LLM_MODEL: str = "gpt-4o-mini"
    DEFAULT_ASR_MODEL: str = "whisper-1"
    DEFAULT_IMAGE_MODEL: str = "dall-e-3"
    IMAGE_PROVIDER: Literal["auto", "dashscope", "ark"] = "auto"
    DASHSCOPE_IDENTITY_ENABLED: bool = False
    DASHSCOPE_IMAGE_WORKSPACE_ID: str = Field(default="", pattern=r"^[A-Za-z0-9_-]*$")
    DASHSCOPE_IMAGE_MODEL: Literal["qwen-image-2.1-turbo"] = "qwen-image-2.1-turbo"
    DEFAULT_EMBEDDING_MODEL: str = "text-embedding-3-small"
    ARK_API_KEY: str = ""
    ARK_BASE_URL: str = "https://ark.cn-beijing.volces.com/api/v3"
    ARK_IMAGE_MODEL: str = "doubao-seedream-4-0-250828"
    ARK_IDENTITY_ENABLED: bool = False
    DEEPSEEK_API_KEY: str = ""
    DEEPSEEK_BASE_URL: str = "https://api.deepseek.com/v1"
    DEEPSEEK_MODEL: str = "deepseek-chat"

    STYLE_PRESETS: dict[str, str] = {
        "chibi_manga": (
            "Masterpiece Japanese anime comic illustration, vibrant cel shading anime style, "
            "clean sharp line art, soft luminous lighting, delicate gradients, cute chibi proportions, "
            "warm cozy atmosphere, expressive characters, highly detailed, clean composition"
        ),
        "warm_watercolor": (
            "Masterpiece soft watercolor storybook illustration, gentle ink outlines, "
            "warm pastel color wash, cozy luminous lighting, subtle paper texture, "
            "delicate emotional atmosphere, whimsical charming details, clean composition"
        ),
        "anime_cel": (
            "High quality modern Japanese anime key visual, crisp cel shading, "
            "beautiful rim lighting, rich harmonious colors, dynamic camera angle, "
            "clean character lines, studio anime quality, masterpiece"
        ),
        "retro_comic": (
            "Vintage retro storybook comic style, nostalgic warm tones, "
            "expressive hand-drawn linework, subtle screen-tone dots, classic comic aesthetic"
        ),
    }

    @field_validator("CORS_ORIGINS", mode="before")
    @classmethod
    def parse_cors_origins(cls, value: Any) -> Any:
        if isinstance(value, str):
            stripped = value.strip()
            if stripped.startswith("["):
                return json.loads(stripped)
            return [origin.strip() for origin in stripped.split(",") if origin.strip()]
        return value

    @model_validator(mode="after")
    def validate_production_secrets(self):
        if (self.DASHSCOPE_IDENTITY_ENABLED or self.ARK_IDENTITY_ENABLED) and not self.ARQ_INLINE:
            raise ValueError("Process-local identity cache requires inline job execution")
        if self.IMAGE_PROVIDER == "dashscope" and not self.DASHSCOPE_API_KEY:
            raise ValueError("DashScope image generation requires its API key")
        if (self.IMAGE_PROVIDER == "ark" or self.ARK_IDENTITY_ENABLED) and not self.ARK_API_KEY:
            raise ValueError("Ark image generation requires its API key")
        if self.CONTENT_REVIEW_ENABLED and not (self.OPENAI_API_KEY or self.WECHAT_CONTENT_REVIEW_ENABLED):
            raise ValueError("A content review provider is required when content review is enabled")
        if self.WECHAT_CONTENT_REVIEW_ENABLED and not self.CONTENT_REVIEW_ENABLED:
            raise ValueError("WeChat content review requires content review to be enabled")
        if self.WECHAT_CONTENT_REVIEW_ENABLED and (not self.WECHAT_APP_ID or not self.WECHAT_APP_SECRET):
            raise ValueError("WeChat content review requires app credentials")
        if self.IMAGE_CONTENT_REVIEW_ENABLED and (not self.CONTENT_REVIEW_ENABLED or not self.OPENAI_API_KEY):
            raise ValueError("Image content review requires an enabled independent review provider")
        if self.PRODUCTION:
            if self.JWT_SECRET == "development-only-change-me-before-production" or len(self.JWT_SECRET) < 32:
                raise ValueError("JWT_SECRET must be a unique value of at least 32 characters in production")
            if not self.COOKIE_SECURE:
                raise ValueError("COOKIE_SECURE must be enabled in production")
            real_asr = (
                (self.ASR_PROVIDER == "dashscope" and bool(self.DASHSCOPE_API_KEY))
                or (self.ASR_PROVIDER in {"auto", "openai"} and bool(self.OPENAI_API_KEY))
                or (self.ASR_PROVIDER in {"auto", "local"} and self.LOCAL_ASR_ENABLED)
            )
            if not real_asr:
                raise ValueError("A real ASR provider is required in production; mock providers are not allowed")
        return self

settings = Settings()
