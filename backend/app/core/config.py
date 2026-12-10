import os
import sys
from pathlib import Path
from typing import List, Optional
from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


def _default_app_data_storage_dir() -> Path:
    if sys.platform == "win32":
        local_app_data = os.environ.get("LOCALAPPDATA") or os.environ.get("APPDATA")
        if local_app_data:
            return Path(local_app_data) / "KONE Recognition Studio" / "storage"
        return Path.home() / "AppData" / "Local" / "KONE Recognition Studio" / "storage"
    return Path.home() / ".local" / "share" / "kone-recognition-studio" / "storage"


class Settings(BaseSettings):
    PROJECT_NAME: str = "KONE Recognition Studio"
    ENVIRONMENT: str = "development"
    DEBUG: bool = True
    API_V1_STR: str = "/api/v1"
    BACKEND_CORS_ORIGINS: List[str] = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
        "http://127.0.0.1:4173",
        "null",
    ]

    BASE_DIR: Path = Path(__file__).resolve().parent.parent.parent
    KONE_STORAGE_DIR: Optional[str] = None
    KONE_DESKTOP_MODE: bool = False

    STORAGE_DIR: Path = BASE_DIR / "storage"
    EXCEL_UPLOADS_DIR: Path = STORAGE_DIR / "uploads" / "excel"
    TEMPLATE_UPLOADS_DIR: Path = STORAGE_DIR / "uploads" / "templates"
    PHOTO_SESSIONS_DIR: Path = STORAGE_DIR / "photo_sessions"
    GENERATED_OUTPUTS_DIR: Path = STORAGE_DIR / "generated"
    PREVIEWS_DIR: Path = STORAGE_DIR / "previews"

    MAX_UPLOAD_SIZE_MB: int = 20

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @model_validator(mode="after")
    def _resolve_storage_paths(self) -> "Settings":
        if self.KONE_STORAGE_DIR and self.KONE_STORAGE_DIR.strip():
            resolved = Path(self.KONE_STORAGE_DIR.strip()).expanduser().resolve()
        elif getattr(sys, "frozen", False) or self.KONE_DESKTOP_MODE:
            resolved = _default_app_data_storage_dir().resolve()
        else:
            resolved = (self.BASE_DIR / "storage").resolve()

        self.STORAGE_DIR = resolved
        self.EXCEL_UPLOADS_DIR = resolved / "uploads" / "excel"
        self.TEMPLATE_UPLOADS_DIR = resolved / "uploads" / "templates"
        self.PHOTO_SESSIONS_DIR = resolved / "photo_sessions"
        self.GENERATED_OUTPUTS_DIR = resolved / "generated"
        self.PREVIEWS_DIR = resolved / "previews"
        return self


settings = Settings()
