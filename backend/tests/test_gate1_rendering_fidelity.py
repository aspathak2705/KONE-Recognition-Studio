"""
Gate 1: Core Rendering Fidelity Targeted Verification.
Uses tmp_path to avoid polluting production storage.
Verifies:
1. Static image preservation (logos/badges saved & rendered).
2. Slide background color preservation.
3. Common AutoShape preservation (ROUNDED_RECTANGLE, OVAL, RIGHT_ARROW, LINE, rotation).
4. Complete static text preservation (> 100 chars, multi-line).
5. Configuration-driven cover content (no hardcoded award/recognition titles).
6. Existing default Dynamic Presentation mode regression.
"""

import io
import uuid
from pathlib import Path
from PIL import Image
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE, MSO_SHAPE_TYPE, MSO_CONNECTOR

from app.core.config import settings
from app.services.template_mimic_service import TemplateMimicService
from app.services.template_aware_adapter import TemplateAwareAdapter
from app.services.dynamic_presentation_service import DynamicPresentationService
from app.services.pptx_renderer import PptxRenderer
from app.schemas.template_mimic import RoleCandidate
from app.schemas.photo_matching import (
    EmployeePhotoMatch,
    PhotoFileMetadata,
    PhotoMatchStatus,
)


def _setup_isolated_env(monkeypatch, tmp_path: Path):
    storage = tmp_path / "storage"
    monkeypatch.setattr(settings, "STORAGE_DIR", storage)
    monkeypatch.setattr(settings, "PHOTO_SESSIONS_DIR", storage / "photo_sessions")
    monkeypatch.setattr(settings, "GENERATED_OUTPUTS_DIR", storage / "generated")
    # Skip COM subprocess rendering in unit test for deterministic <2s execution
    monkeypatch.setattr(PptxRenderer, "render_presentation_slides", staticmethod(lambda *a, **kw: []))
    return storage


def _make_png(color=(0, 114, 206), size=(60, 60)) -> bytes:
    img = Image.new("RGB", size, color=color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _create_mock_records(session_id: str, storage: Path) -> list[EmployeePhotoMatch]:
    photos_dir = storage / "photo_sessions" / session_id / "photos"
    photos_dir.mkdir(parents=True, exist_ok=True)
    png_bytes = _make_png((20, 40, 80), (80, 80))

    records = []
    for i in range(2):
        fid = uuid.uuid4().hex
        p = photos_dir / f"{fid}.png"
        p.write_bytes(png_bytes)
        meta = PhotoFileMetadata(
            file_id=fid,
            original_filename=f"emp_{i}.png",
            normalized_stem=f"emp_{i}",
            extension=".png",
            width=80,
            height=80,
            format="PNG",
            relative_path=f"photos/{fid}.png",
            file_size_bytes=len(png_bytes),
            preview_url=f"/api/photos/{session_id}/{fid}/preview",
        )
        name = f"Record Person {i + 1}"
        records.append(
            EmployeePhotoMatch(
                employee_record_index=i,
                employee_name=name,
                normalized_name=name.lower(),
                award_name="Category Alpha",
                designation="Specialist",
                branch="Hub A",
                match_status=PhotoMatchStatus.MATCHED,
                is_resolved=True,
                assigned_file=meta,
            )
        )
    return records


def _build_fidelity_master_pptx() -> bytes:
    prs = Presentation()
    prs.slide_width = Inches(13.333)
    prs.slide_height = Inches(7.500)
    blank = prs.slide_layouts[6]

    # Slide 1: Cover with solid background, logo, custom cover title, and >100 char static footer
    s1 = prs.slides.add_slide(blank)
    s1.background.fill.solid()
    s1.background.fill.fore_color.rgb = RGBColor(10, 25, 47)

    # Small static logo (< 0.8 in)
    logo_stream = io.BytesIO(_make_png((255, 200, 0), (40, 40)))
    s1.shapes.add_picture(logo_stream, Inches(0.5), Inches(0.4), width=Inches(0.6), height=Inches(0.6))

    # Custom cover title (must NOT become ANNUAL EMPLOYEE RECOGNITION)
    tb_cov = s1.shapes.add_textbox(Inches(1.0), Inches(2.0), Inches(10.0), Inches(1.2))
    r_cov = tb_cov.text_frame.paragraphs[0].add_run()
    r_cov.text = "Custom Quarterly Showcase Deck"
    r_cov.font.name = "Arial"
    r_cov.font.size = Pt(34)
    r_cov.font.color.rgb = RGBColor(255, 255, 255)

    # Long static footer (> 100 chars)
    long_footer = (
        "Confidential Internal Corporate Presentation — Prepared exclusively for regional leadership "
        "and operations review across all participating business units in 2026."
    )
    tb_foot = s1.shapes.add_textbox(Inches(0.5), Inches(6.8), Inches(12.0), Inches(0.5))
    r_foot = tb_foot.text_frame.paragraphs[0].add_run()
    r_foot.text = long_footer
    r_foot.font.size = Pt(10)
    r_foot.font.color.rgb = RGBColor(200, 210, 220)

    # Slide 2: Content slide with background color, AutoShapes, Line, and card clusters
    s2 = prs.slides.add_slide(blank)
    s2.background.fill.solid()
    s2.background.fill.fore_color.rgb = RGBColor(242, 246, 250)

    # Static decorative shapes
    oval = s2.shapes.add_shape(MSO_SHAPE.OVAL, Inches(12.0), Inches(0.3), Inches(0.6), Inches(0.6))
    oval.fill.solid()
    oval.fill.fore_color.rgb = RGBColor(0, 114, 206)

    arrow = s2.shapes.add_shape(MSO_SHAPE.RIGHT_ARROW, Inches(0.4), Inches(0.4), Inches(0.5), Inches(0.3))
    arrow.rotation = 15.0
    arrow.fill.solid()
    arrow.fill.fore_color.rgb = RGBColor(0, 47, 108)

    s2.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, Inches(0.5), Inches(1.4), Inches(12.5), Inches(1.4))

    # Card 1 & Card 2 with ROUNDED_RECTANGLE
    for idx, x_pos in enumerate([1.2, 7.0]):
        card = s2.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(x_pos), Inches(2.0), Inches(5.0), Inches(4.0))
        card.fill.solid()
        card.fill.fore_color.rgb = RGBColor(255, 255, 255)

        tb = s2.shapes.add_textbox(Inches(x_pos + 0.3), Inches(2.3), Inches(4.2), Inches(1.5))
        run = tb.text_frame.add_paragraph().add_run()
        run.text = f"Sample Item {idx + 1}"
        run.font.size = Pt(16)

    buf = io.BytesIO()
    prs.save(buf)
    return buf.getvalue()


def test_gate1_rendering_fidelity(monkeypatch, tmp_path: Path):
    storage = _setup_isolated_env(monkeypatch, tmp_path)
    session_id = uuid.uuid4().hex
    records = _create_mock_records(session_id, storage)
    master_bytes = _build_fidelity_master_pptx()

    tpl_cfg = TemplateMimicService.analyze_and_register_template("fidelity_master.pptx", master_bytes)

    # Verify extraction
    s1_cfg = tpl_cfg.slides[0]
    assert s1_cfg.background_color_rgb == "0A192F"
    s2_cfg = tpl_cfg.slides[1]
    assert s2_cfg.background_color_rgb == "F2F6FA"

    # Mark long footer on slide 1 as STATIC explicitly
    footer_elem = next(e for e in s1_cfg.elements if e.full_text and "Confidential Internal" in e.full_text)
    assert len(footer_elem.full_text) > 100
    tpl_cfg = TemplateMimicService.update_element_role(
        tpl_cfg.template_id, 0, footer_elem.element_id, RoleCandidate.STATIC
    )

    # Render via TemplateAwareAdapter
    gen_res = TemplateAwareAdapter.render_presentation(session_id, records, tpl_cfg)
    out_prs = Presentation(gen_res.pptx_path)

    # Slide 1 checks: background, static logo image, full static footer, non-hardcoded cover title
    out_s1 = out_prs.slides[0]
    assert out_s1.background.fill.fore_color.rgb == RGBColor(10, 25, 47)

    s1_pics = [sh for sh in out_s1.shapes if sh.shape_type == MSO_SHAPE_TYPE.PICTURE]
    assert len(s1_pics) == 1  # Static logo preserved

    s1_texts = [sh.text_frame.text for sh in out_s1.shapes if sh.has_text_frame]
    assert any("Custom Quarterly Showcase Deck" in t for t in s1_texts)
    assert not any("ANNUAL EMPLOYEE RECOGNITION" in t for t in s1_texts)
    assert not any("Honoring Excellence" in t for t in s1_texts)
    assert any("units in 2026." in t for t in s1_texts)  # Not truncated at 100 chars

    # Slide 2 checks: background, OVAL, RIGHT_ARROW (with rotation), LINE connector, ROUNDED_RECTANGLE card
    out_s2 = out_prs.slides[1]
    assert out_s2.background.fill.fore_color.rgb == RGBColor(242, 246, 250)

    auto_shapes = [
        sh.auto_shape_type.name
        for sh in out_s2.shapes
        if sh.shape_type == MSO_SHAPE_TYPE.AUTO_SHAPE
    ]
    assert "OVAL" in auto_shapes
    assert "RIGHT_ARROW" in auto_shapes
    assert "ROUNDED_RECTANGLE" in auto_shapes

    rotated = [sh for sh in out_s2.shapes if round(sh.rotation, 1) == 15.0]
    assert len(rotated) >= 1

    lines = [sh for sh in out_s2.shapes if sh.shape_type == MSO_SHAPE_TYPE.LINE]
    assert len(lines) >= 1


def test_gate1_default_dynamic_regression(monkeypatch, tmp_path: Path):
    storage = _setup_isolated_env(monkeypatch, tmp_path)
    session_id = uuid.uuid4().hex
    records = _create_mock_records(session_id, storage)

    gen_res = DynamicPresentationService.generate_presentation_from_dataset(session_id, records)
    assert gen_res.is_valid is True
    assert Path(gen_res.pptx_path).exists()
