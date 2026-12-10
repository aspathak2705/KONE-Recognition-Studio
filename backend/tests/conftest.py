import pytest
from pathlib import Path
from app.core.config import settings


@pytest.fixture(autouse=True)
def isolate_app_storage(monkeypatch, tmp_path: Path):
    """
    Isolates all backend storage directories to pytest's tmp_path so tests
    never pollute or depend on real application storage.
    """
    storage = tmp_path / "storage"
    monkeypatch.setattr(settings, "STORAGE_DIR", storage)
    monkeypatch.setattr(settings, "EXCEL_UPLOADS_DIR", storage / "uploads" / "excel")
    monkeypatch.setattr(settings, "TEMPLATE_UPLOADS_DIR", storage / "uploads" / "templates")
    monkeypatch.setattr(settings, "PHOTO_SESSIONS_DIR", storage / "photo_sessions")
    monkeypatch.setattr(settings, "GENERATED_OUTPUTS_DIR", storage / "generated")
    monkeypatch.setattr(settings, "PREVIEWS_DIR", storage / "previews")
    return storage
