import openpyxl
from io import BytesIO
from typing import Dict, List, Optional
from app.schemas.recognition import (
    RecognitionRecord,
    ValidationErrorItem,
    ExcelValidationResponse,
    FieldSchemaInfo,
    SchemaResponse,
)

HEADER_MAPPINGS: Dict[str, List[str]] = {
    "employee_name": [
        "employee_name",
        "employee name",
        "name",
        "emp_name",
        "full name",
        "full_name",
        "recipient",
        "recipient_name",
        "recipient name",
        "honoree",
        "nominee",
        "winner",
        "person",
        "staff_name",
    ],
    "designation": [
        "designation",
        "role",
        "title",
        "job_title",
        "job title",
        "position",
        "recipient_designation",
        "recipient designation",
        "recipient_role",
    ],
    "branch": [
        "branch",
        "location",
        "office",
        "city",
        "unit",
        "branch_name",
        "recipient_location",
        "recipient location",
        "department",
        "recipient_department",
        "recipient department",
    ],
    "award_name": [
        "award_name",
        "award name",
        "award",
        "recognition",
        "category",
        "award_title",
        "award category",
    ],
}

CANONICAL_FIELDS = list(HEADER_MAPPINGS.keys())


def get_schema_info() -> SchemaResponse:
    fields = [
        FieldSchemaInfo(
            field_name="employee_name",
            canonical_header="employee_name",
            accepted_aliases=HEADER_MAPPINGS["employee_name"],
            required=True,
            description="Employee or recipient name (auto-detected from any matching name/recipient column)",
        ),
        FieldSchemaInfo(
            field_name="designation",
            canonical_header="designation",
            accepted_aliases=HEADER_MAPPINGS["designation"],
            required=False,
            description="Employee role, designation, or job title (optional)",
        ),
        FieldSchemaInfo(
            field_name="branch",
            canonical_header="branch",
            accepted_aliases=HEADER_MAPPINGS["branch"],
            required=False,
            description="Branch, location, department, or office (optional)",
        ),
        FieldSchemaInfo(
            field_name="award_name",
            canonical_header="award_name",
            accepted_aliases=HEADER_MAPPINGS["award_name"],
            required=False,
            description="Award or recognition category (defaults to 'Recognition' if not present)",
        ),
    ]
    return SchemaResponse(
        required_fields=fields,
        accepted_formats=[".xlsx"],
        rules=[
            "First row must contain header columns.",
            "Any column names are accepted; all columns are preserved in extra_fields for Template Mimic mapping.",
            "Name/recipient and award/category columns are detected flexibly, with safe fallbacks.",
        ],
    )


def normalize_header(header_text: str) -> str:
    cleaned = str(header_text).strip().lower().replace("-", "_").replace(" ", "_")
    for canonical, aliases in HEADER_MAPPINGS.items():
        normalized_aliases = [a.lower().replace("-", "_").replace(" ", "_") for a in aliases]
        if cleaned in normalized_aliases:
            return canonical
    return cleaned


def _resolve_fallback_column(
    raw_headers: List[str], col_map: Dict[str, int], target: str, keywords: List[str]
) -> Optional[int]:
    if target in col_map:
        return col_map[target]
    for idx, raw_val in enumerate(raw_headers):
        if raw_val is None:
            continue
        low = str(raw_val).strip().lower()
        if any(k in low for k in keywords):
            return idx
    return None


def parse_and_validate_excel(
    file_content: bytes,
    filename: str,
    required_fields: Optional[List[str]] = None,
) -> ExcelValidationResponse:
    try:
        wb = openpyxl.load_workbook(filename=BytesIO(file_content), data_only=True)
    except Exception as e:
        return ExcelValidationResponse(
            valid=False,
            filename=filename,
            total_rows=0,
            valid_rows=0,
            invalid_rows=0,
            duplicate_rows=0,
            detected_columns=[],
            errors=[ValidationErrorItem(row=0, column="file", message=f"Corrupted or invalid Excel file: {str(e)}")],
            records=[],
        )

    sheet = wb.active
    if sheet is None or sheet.max_row < 1:
        return ExcelValidationResponse(
            valid=False,
            filename=filename,
            total_rows=0,
            valid_rows=0,
            invalid_rows=0,
            duplicate_rows=0,
            detected_columns=[],
            errors=[ValidationErrorItem(row=0, column="sheet", message="Excel worksheet contains no data.")],
            records=[],
        )

    # Extract all headers from row 1 without rejecting custom column names
    raw_headers = [cell.value for cell in next(sheet.iter_rows(min_row=1, max_row=1))]
    col_map: Dict[str, int] = {}
    detected_cols: List[str] = []
    header_indices: List[tuple] = []  # (idx, raw_header, normalized_key)

    for idx, raw_val in enumerate(raw_headers):
        if raw_val is not None and str(raw_val).strip():
            raw_str = str(raw_val).strip()
            detected_cols.append(raw_str)
            normalized = normalize_header(raw_str)
            snake_raw = raw_str.lower().replace("-", "_").replace(" ", "_")
            header_indices.append((idx, raw_str, snake_raw))
            if normalized not in col_map:
                col_map[normalized] = idx

    if not detected_cols:
        return ExcelValidationResponse(
            valid=False,
            filename=filename,
            total_rows=0,
            valid_rows=0,
            invalid_rows=0,
            duplicate_rows=0,
            detected_columns=[],
            errors=[ValidationErrorItem(row=1, column="header", message="No header columns found in row 1.")],
            records=[],
        )

    # Resolve canonical indices dynamically with smart keyword + positional fallbacks
    emp_idx = _resolve_fallback_column(
        raw_headers, col_map, "employee_name", ["recipient", "employee", "name", "nominee", "winner", "honoree"]
    )
    if emp_idx is None:
        # Fallback to first non-empty header column
        emp_idx = header_indices[0][0]

    desig_idx = _resolve_fallback_column(
        raw_headers, col_map, "designation", ["designation", "role", "title", "position"]
    )
    branch_idx = _resolve_fallback_column(
        raw_headers, col_map, "branch", ["location", "branch", "department", "office", "city", "unit"]
    )
    award_idx = _resolve_fallback_column(
        raw_headers, col_map, "award_name", ["award", "category", "recognition"]
    )

    records: List[RecognitionRecord] = []
    errors: List[ValidationErrorItem] = []
    seen_combinations: set = set()
    duplicate_count = 0

    row_idx = 1
    for row_cells in sheet.iter_rows(min_row=2):
        row_idx += 1
        cell_values = [cell.value for cell in row_cells]
        if not any(v is not None and str(v).strip() for v in cell_values):
            continue

        def _cell_str(c_idx: Optional[int]) -> str:
            if c_idx is None or c_idx >= len(row_cells):
                return ""
            v = row_cells[c_idx].value
            return str(v).strip() if v is not None else ""

        # Preserve EVERY column dynamically in extra_fields
        extra_fields: Dict[str, str] = {}
        for c_idx, raw_hdr, snake_hdr in header_indices:
            val_str = _cell_str(c_idx)
            extra_fields[raw_hdr] = val_str
            extra_fields[snake_hdr] = val_str

        emp_name = _cell_str(emp_idx)
        row_errors: List[str] = []
        if not emp_name:
            # Fallback to first non-empty text value in the row
            for c_idx, _, _ in header_indices:
                cand = _cell_str(c_idx)
                if cand:
                    emp_name = cand
                    break

        if not emp_name:
            msg = "Row contains no identifiable name/value."
            row_errors.append(msg)
            errors.append(ValidationErrorItem(row=row_idx, column="employee_name", message=msg))

        desig = _cell_str(desig_idx)
        branch = _cell_str(branch_idx)
        award = _cell_str(award_idx) or "Recognition"

        if not row_errors:
            combo_key = (emp_name.lower(), desig.lower(), branch.lower(), award.lower())
            if combo_key in seen_combinations:
                msg = f"Duplicate record detected for '{emp_name}' with category '{award}'"
                row_errors.append(msg)
                errors.append(ValidationErrorItem(row=row_idx, column="duplicate", message=msg))
                duplicate_count += 1
            else:
                seen_combinations.add(combo_key)

        records.append(
            RecognitionRecord(
                row_number=row_idx,
                employee_name=emp_name,
                designation=desig,
                branch=branch,
                award_name=award,
                extra_fields=extra_fields,
                is_valid=len(row_errors) == 0,
                errors=row_errors,
            )
        )

    total_rows = len(records)
    valid_rows = sum(1 for r in records if r.is_valid)
    invalid_rows = total_rows - valid_rows

    return ExcelValidationResponse(
        valid=(invalid_rows == 0 and total_rows > 0),
        filename=filename,
        total_rows=total_rows,
        valid_rows=valid_rows,
        invalid_rows=invalid_rows,
        duplicate_rows=duplicate_count,
        detected_columns=detected_cols,
        errors=errors,
        records=records,
    )
