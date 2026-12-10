"""
Gate 5: Desktop Storage, Entry Point & Health Verification.
"""

import json
import subprocess
import sys
from pathlib import Path
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import app


def test_storage_resolution_modes(monkeypatch, tmp_path: Path):
    # 1. Explicit KONE_STORAGE_DIR override
    custom_dir = tmp_path / "custom_kone_data"
    s_override = Settings(KONE_STORAGE_DIR=str(custom_dir), KONE_DESKTOP_MODE=True)
    assert s_override.STORAGE_DIR == custom_dir.resolve()
    assert s_override.GENERATED_OUTPUTS_DIR == custom_dir.resolve() / "generated"
    assert s_override.PREVIEWS_DIR == custom_dir.resolve() / "previews"

    # 2. Desktop mode AppData resolution (not inside BASE_DIR)
    fake_local_app_data = tmp_path / "AppDataLocal"
    monkeypatch.setenv("LOCALAPPDATA", str(fake_local_app_data))
    s_desktop = Settings(KONE_DESKTOP_MODE=True, KONE_STORAGE_DIR=None)
    expected_appdata = (fake_local_app_data / "KONE Recognition Studio" / "storage").resolve()
    assert s_desktop.STORAGE_DIR == expected_appdata
    assert s_desktop.PHOTO_SESSIONS_DIR == expected_appdata / "photo_sessions"

    # 3. Default dev mode resolution
    s_dev = Settings(KONE_DESKTOP_MODE=False, KONE_STORAGE_DIR=None)
    assert s_dev.STORAGE_DIR == (s_dev.BASE_DIR / "storage").resolve()


def test_run_server_com_worker_check():
    run_server = Path(__file__).resolve().parent.parent / "run_server.py"
    res = subprocess.run(
        [sys.executable, str(run_server), "--com-worker", "check"],
        capture_output=True,
        text=True,
        timeout=15,
    )
    assert res.returncode == 0
    payload = json.loads(res.stdout.strip())
    assert "available" in payload


def test_fastapi_health_endpoint():
    client = TestClient(app)
    res = client.get("/health")
    assert res.status_code == 200
    assert res.json()["status"] == "ok"
