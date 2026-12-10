"""
Focused upstream & delivery verification tests (isolated in tmp_path via conftest.py).
Covers:
1. Excel parser (valid input, normalized columns, missing required fields, invalid file).
2. Photo matching (matched, unmatched, invalid/corrupt image handling).
3. Award grouping (grouping and ordering).
4. History & download API (persistent entries, PPTX download, missing artifact handling).
"""

import io
import uuid
from pathlib import Path
import openpyxl
from PIL import Image
from pptx import Presentation
from fastapi.testclient import TestClient

from app.main import app
from app.core.config import settings
from app.services.excel_parser import parse_and_validate_excel
from app.services.photo_matching_service import PhotoMatchingService
from app.services.award_grouping_service import group_employees_by_award
from app.services.dynamic_presentation_service import DynamicPresentationService
from app.services.pptx_renderer import PptxRenderer
from app.schemas.recognition import RecognitionRecord
from app.schemas.photo_matching import PhotoMatchStatus


def _make_xlsx_bytes(headers: list[str], rows: list[list[str]]) -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(headers)
    for r in rows:
        ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _make_png_bytes(color=(0, 47, 108)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (60, 60), color=color).save(buf, format="PNG")
    return buf.getvalue()


def test_excel_parser_valid_and_invalid():
    # Valid workbook with alias headers
    xlsx_bytes = _make_xlsx_bytes(
        ["Full Name", "Role", "Location", "Category"],
        [
            ["Alice Johnson", "Senior Engineer", "Helsinki", "Safety Star"],
            ["Bob Smith", "Technician", "Espoo", "Innovation"],
        ],
    )
    res = parse_and_validate_excel(xlsx_bytes, "valid.xlsx")
    assert res.valid is True
    assert res.valid_rows == 2
    assert res.records[0].employee_name == "Alice Johnson"
    assert res.records[0].award_name == "Safety Star"
    assert res.records[0].designation == "Senior Engineer"

    # Missing required award column
    bad_xlsx = _make_xlsx_bytes(["Full Name", "Role"], [["Alice Johnson", "Engineer"]])
    bad_res = parse_and_validate_excel(bad_xlsx, "missing_award.xlsx")
    assert bad_res.valid is False
    assert len(bad_res.errors) >= 1

    # Corrupt file bytes
    corrupt_res = parse_and_validate_excel(b"not-an-excel-file", "corrupt.xlsx")
    assert corrupt_res.valid is False


def test_photo_matching_and_invalid_image():
    session_id = uuid.uuid4().hex
    png = _make_png_bytes()

    p_valid = PhotoMatchingService.save_photo_file(session_id, "Alice_Johnson.png", png)
    p_corrupt = PhotoMatchingService.save_photo_file(session_id, "Bob_Smith.png", b"corrupt-bytes")
    assert p_valid.is_valid is True
    assert p_corrupt.is_valid is False

    records = [
        RecognitionRecord(row_number=1, employee_name="Alice Johnson", award_name="Safety Star"),
        RecognitionRecord(row_number=2, employee_name="Bob Smith", award_name="Safety Star"),
        RecognitionRecord(row_number=3, employee_name="Charlie Missing", award_name="Innovation"),
    ]
    session = PhotoMatchingService.match_photos_to_employees(session_id, records, [p_valid, p_corrupt])

    assert session.matched_count == 1
    assert session.missing_count == 2
    assert session.invalid_images_count == 1
    assert session.is_dataset_ready is False
    assert session.employee_matches[0].match_status == PhotoMatchStatus.MATCHED
    assert session.employee_matches[2].match_status == PhotoMatchStatus.MISSING


def test_award_grouping_and_history_download(monkeypatch):
    monkeypatch.setattr(PptxRenderer, "render_presentation_slides", staticmethod(lambda *a, **kw: []))
    session_id = uuid.uuid4().hex
    png = _make_png_bytes()

    p1 = PhotoMatchingService.save_photo_file(session_id, "Alice_Johnson.png", png)
    p2 = PhotoMatchingService.save_photo_file(session_id, "Bob_Smith.png", png)
    records = [
        RecognitionRecord(row_number=1, employee_name="Alice Johnson", award_name="Safety Star", designation="Lead"),
        RecognitionRecord(row_number=2, employee_name="Bob Smith", award_name="Innovation", designation="Dev"),
    ]
    session = PhotoMatchingService.match_photos_to_employees(session_id, records, [p1, p2])
    assert session.is_dataset_ready is True

    groups = group_employees_by_award(session.employee_matches)
    assert len(groups) == 2

    gen_res = DynamicPresentationService.generate_presentation_from_dataset(
        session_id=session_id,
        employees=session.employee_matches,
    )
    assert gen_res.can_download is True

    client = TestClient(app)
    hist = client.get("/api/generations/history")
    assert hist.status_code == 200
    hdata = hist.json()
    assert hdata["total_count"] == 1
    assert hdata["items"][0]["can_download"] is True

    dl = client.get(gen_res.download_url)
    assert dl.status_code == 200
    assert len(dl.content) > 0
    prs = Presentation(io.BytesIO(dl.content))
    assert len(prs.slides) >= 3

    # Missing artifact returns controlled error & honest history status
    Path(gen_res.pptx_path).unlink()
    hist_missing = client.get("/api/generations/history").json()
    assert hist_missing["items"][0]["can_download"] is False
    assert hist_missing["items"][0]["delivery_status"] == "ARTIFACT_MISSING"
    dl_missing = client.get(gen_res.download_url)
    assert dl_missing.status_code == 404
