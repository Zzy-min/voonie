import time
import io
import uuid
from pathlib import Path
from voonie.backend.app.core.config import Settings, settings

class StorageService:
    def __init__(self, app_settings: Settings = settings):
        self.settings = app_settings
        self.base_dir = app_settings.TEMP_MEDIA_DIR
        self.base_dir.mkdir(parents=True, exist_ok=True)

    def save_bytes(self, data: bytes, suffix: str = ".png") -> Path:
        file_id = f"{uuid.uuid4().hex[:12]}_{int(time.time())}{suffix}"
        file_path = self.base_dir / file_id
        with open(file_path, "wb") as f:
            f.write(data)
        return file_path

    def get_file_url(self, file_path: str | Path) -> str:
        path = Path(file_path)
        base_url = self.settings.MEDIA_PUBLIC_BASE.rstrip("/")
        return f"{base_url}/media/{path.name}"

    def thumbnail(self, path: Path) -> bytes:
        from PIL import Image

        cache_path = path.with_name(f"{path.stem}_thumb.jpg")
        try:
            if cache_path.is_file() and cache_path.stat().st_mtime >= path.stat().st_mtime:
                return cache_path.read_bytes()
        except OSError:
            pass
        with Image.open(path) as image:
            image.thumbnail((480, 480), Image.Resampling.LANCZOS)
            output = io.BytesIO()
            image.convert("RGB").save(output, format="JPEG", quality=78)
            data = output.getvalue()
        try:
            tmp_path = cache_path.with_suffix(f".{uuid.uuid4().hex}.jpg.tmp")
            try:
                tmp_path.write_bytes(data)
                tmp_path.replace(cache_path)
            finally:
                tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        return data

    def delete(self, file_path: str | Path | None) -> bool:
        if not file_path:
            return False
        base = self.base_dir.resolve()
        candidate = Path(file_path)
        if candidate.is_absolute():
            path = candidate.resolve()
        else:
            direct = candidate.resolve()
            path = direct if direct.is_relative_to(base) else (base / candidate).resolve()
        if path == base or not path.is_relative_to(base):
            return False
        if not path.is_file():
            return False
        path.unlink()
        thumb_path = path.with_name(f"{path.stem}_thumb.jpg")
        if thumb_path.is_file() and thumb_path.resolve().is_relative_to(base):
            try:
                thumb_path.unlink()
            except OSError:
                pass
        return True

    def cleanup_expired_files(self, referenced_keys: set[str] | None = None) -> int:
        """无痕零沉淀策略：清除超过 TTL 的临时文件"""
        referenced_names = set()
        for key in (referenced_keys or set()):
            p = Path(key)
            referenced_names.add(p.name)
            referenced_names.add(f"{p.stem}_thumb.jpg")
        now = time.time()
        ttl_seconds = self.settings.TEMP_FILE_TTL_HOURS * 3600
        deleted = 0
        for item in self.base_dir.glob("*"):
            if item.is_file():
                if item.name in referenced_names:
                    continue
                file_age = now - item.stat().st_mtime
                if file_age > ttl_seconds:
                    try:
                        item.unlink()
                        deleted += 1
                    except Exception:
                        pass
        return deleted

storage_service = StorageService()
