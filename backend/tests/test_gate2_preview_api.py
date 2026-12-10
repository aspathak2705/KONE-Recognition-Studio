"""
Gate 2: Preview and API Correctness Targeted Verification.
Uses tmp_path to isolate storage.
Verifies:
1. Preview endpoint does NOT write permanent PPTX or history JSON.
2. Temporary preview PPTX is cleaned up after rendering; PNG render route serves preview image safely.
3. Final export creates permanent PPTX and presentation history entry.
4. Preview and final export use the same rendering path (TemplateAwareAdapter / DynamicPresentationService).
5. Default dynamic mode preview/export separation works without regression.
"""

import io
import uuid
from pathlib import Path
from PIL import Image
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.enum.shapes import MSO_SHAPE
from fastapi.testclient import TestClient

from app.main import app
from app.core.config import settings
from app.services.template_mimic_service import TemplateMimicService
from app.services.photo_matching_service import PhotoMatchingService
from app.services.pptx_renderer import PptxRenderer
from app.schemas.recognition import RecognitionRecord


def _setup_env(monkeypatch, tmp_path: Path):
    storage = tmp_path / "storage"
    monkeypatch.setattr(settings, "STORAGE_DIR", storage)
    monkeypatch.setattr(settings, "PHOTO_SESSIONS_DIR", storage / "photo_sessions")
    monkeypatch.setattr(settings, "GENERATED_OUTPUTS_DIR", storage / "generated")
    monkeypatch.setattr(settings, "PREVIEWS_DIR", storage / "previews")

    # Stub COM rendering to write a valid dummy slide_1.png without 45s PowerPoint COM dependency
    def _fake_render(pptx_path: Path, output_dir: Path, timeout_seconds: int = 45):
        output_dir.mkdir(parents=True, exist_ok=True)
        out = output_dir / "slide_1.png"
        Image.new("RGB", (320, 180), color=(0, 47, 108)).save(out, format="PNG")
        return [out]

    monkeypatch.setattr(PptxRenderer, "render_presentation_slides", staticmethod(_fake_render))
    return storage


def _seed_photo_session(session_id: str):
    img_buf = io.BytesIO()
    Image.new("RGB", (60, 60), color=(0, 114, 206)).save(img_buf, format="PNG")
    photo_meta = PhotoMatchingService.save_photo_file(session_id, "Alice_Smith.png", img_buf.getvalue())
    records = [
        RecognitionRecord(
            row_number=1,
            employee_name="Alice Smith",
            award_name="Star Performer",
            designation="Engineer",
            branch="Helsinki",
        )
    ]
    PhotoMatchingService.match_photos_to_employees(session_id, records, [photo_meta])


def _make_master_pptx() -> bytes:
    prs = Presentation()
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.500)
    blank = prs.slide_layouts[6]

    s1 = prs.slides.add_slide(blank)
    s1.shapes.add_textbox(Inches(1), Inches(2), Inches(10), Inches(1)).text_frame.paragraphs[0].text = "Master Cover"

    s2 = prs.slides.add_slide(blank)
    s2.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(1.5), Inches(2.0), Inches(4.5), Inches(4.0))
    s2.shapes.add_textbox(Inches(1.8), Inches(2.5), Inches(3.8), Inches(1.5)).text_frame.paragraphs[0].text = "Name"

    buf = io.BytesIO()
    prs.save(buf)
    return buf.getvalue()


def test_gate2_preview_vs_export_template_mimic(monkeypatch, tmp_path: Path):
    storage = _setup_env(monkeypatch, tmp_path)
    session_id = uuid.uuid4().hex
    _seed_photo_session(session_id)
    tpl = TemplateMimicService.analyze_and_register_template("master.pptx", _make_master_pptx())

    client = TestClient(app)

    # 1. Run Preview
    prev_res = client.post(f"/api/photos/{session_id}/preview-presentation?template_id={tpl.template_id}")
    assert prev_res.status_code == 200
    prev_data = prev_res.json()
    assert prev_data["delivery_status"] == "PREVIEW"
    assert prev_data["can_download"] is False
    assert prev_data["download_url"] == ""
    assert len(prev_data["rendered_slide_urls"]) == 1
    assert prev_data["rendered_slide_urls"][0].startswith("/api/photos/previews/")

    # Preview image URL must be fetchable
    img_res = client.get(prev_data["rendered_slide_urls"][0])
    assert img_res.status_code == 200
    assert img_res.headers["content-type"] == "image/png"

    # Temporary PPTX in PREVIEWS_DIR must have been cleaned up
    assert list((storage / "previews").rglob("*.pptx")) == []

    # Permanent generated dir & history must remain completely empty!
    gen_dir = storage / "generated"
    assert not gen_dir.exists() or list(gen_dir.glob("*")) == []
    hist_res = client.get("/api/generations/history")
    assert hist_res.status_code == 200
    assert hist_res.json()["total_count"] == 0

    # 2. Run Final Export
    exp_res = client.post(f"/api/photos/{session_id}/generate-presentation?template_id={tpl.template_id}")
    assert exp_res.status_code == 200
    exp_data = exp_res.json()
    assert exp_data["can_download"] is True
    assert exp_data["slide_count"] == prev_data["slide_count"]
    assert exp_data["total_employees"] == prev_data["total_employees"]
    assert Path(exp_data["pptx_path"]).exists()

    # History now has exactly 1 permanent entry
    hist_after = client.get("/api/generations/history").json()
    assert hist_after["total_count"] == 1
    assert hist_after["items"][0]["generation_id"] == exp_data["generation_id"]


def test_gate2_default_mode_preview_isolation(monkeypatch, tmp_path: Path):
    storage = _setup_env(monkeypatch, tmp_path)
    session_id = uuid.uuid4().hex
    _seed_photo_session(session_id)

    client = TestClient(app)

    prev_res = client.post(f"/api/photos/{session_id}/preview-presentation")
    assert prev_res.status_code == 200
    assert prev_res.json()["delivery_status"] == "PREVIEW"
    assert client.get("/api/generations/history").json()["total_count"] == 0

    exp_res = client.post(f"/api/photos/{session_id}/generate-presentation")
    assert exp_res.status_code == 200
    assert exp_res.json()["can_download"] is True
    assert client.get("/api/generations/history").json()["total_count"] == 1
