#!/usr/bin/env python3
"""
Zero-dependency XLSX extractor for TimeX Logistics workbooks.
Extracts all structured operational sheets (plus compact snapshots for render/print
sheets) into a deterministic JSON bundle suitable for one-time idempotent DB preset.
"""
import hashlib
import json
import re
import sys
import zipfile
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path

NS = {
    "m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
}

EXCEL_EPOCH = datetime(1899, 12, 30)

DATE_COL_HINTS = {
    "Booking Date",
    "Delivery Date",
    "Receipt Recorded Date",
    "Hisaab Date",
    "Payment Date",
    "Date",
    "Month",
    "Payment Month",
    "Advance Date",
    "Paid Date",
    "Invoice Date",
    "Period From",
    "Period To",
    "Transfer Date",
    "Checkpoint Date",
    "Print Date",
    "Print Start Date",
    "Closing Date",
    "Source Date",
}

DATETIME_COL_HINTS = {
    "Delivered At",
    "Booking Saved At",
    "Saved At",
}

RENDER_SHEETS = {
    "Billing First Invoice Snapshot",
    "Sonu Date Range Print Render",
    "TimeX Shahdol Print Render",
    "Surydev Print Render",
    "Rajesh Print Render",
    "GS Mohan Print Render",
    "Sandhya Print Render",
    "Sonu Print Render",
    "Inactive Staff Print Template",
    "Manish Print Render",
    "Ansh Print Render",
    "Manifest Print",
    "Billing Prototype - Credit",
    "Billing Prototype - Courier",
    "Billing Invoice Render",
    "Billing Supporting Render",
    "Billing Combined Print",
}


def col_to_idx(ref: str) -> int:
    m = re.match(r"([A-Z]+)", ref or "")
    n = 0
    for ch in (m.group(1) if m else ""):
        n = n * 26 + (ord(ch) - 64)
    return max(0, n - 1)


def is_excel_serial(val: str) -> bool:
    s = val.strip()
    if not re.match(r"^\d+(\.\d+)?$", s):
        return False
    try:
        f = float(s)
        return 35000 <= f <= 60000
    except ValueError:
        return False


def format_excel_date(val: str, include_time: bool = False) -> str:
    s = val.strip()
    if not is_excel_serial(s):
        return s
    f = float(s)
    dt = EXCEL_EPOCH + timedelta(days=f)
    if include_time or (abs(f - round(f)) > 1e-6):
        return dt.strftime("%Y-%m-%dT%H:%M:%S")
    return dt.strftime("%Y-%m-%d")


def clean_cell(header: str, raw: str, cell_type: str | None) -> str:
    if raw is None:
        return ""
    s = str(raw).replace("\r\n", "\n").strip()
    if not s:
        return ""
    if cell_type in ("s", "inlineStr"):
        return s
    if header in DATETIME_COL_HINTS and is_excel_serial(s):
        return format_excel_date(s, include_time=True)
    if header in DATE_COL_HINTS and is_excel_serial(s):
        return format_excel_date(s, include_time=False)
    if cell_type in (None, "n") and re.match(r"^-?\d+\.0$", s):
        return s[:-2]
    return s


def extract_workbook(xlsx_path: Path) -> dict:
    raw_bytes = xlsx_path.read_bytes()
    source_sha256 = hashlib.sha256(raw_bytes).hexdigest()

    sheets_meta = []
    sheets_data = {}
    t_tag = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t"

    with zipfile.ZipFile(xlsx_path) as z:
        wb = ET.fromstring(z.read("xl/workbook.xml"))
        rels = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
        rel_map = {el.attrib["Id"]: el.attrib["Target"] for el in rels}

        shared: list[str] = []
        if "xl/sharedStrings.xml" in z.namelist():
            ss = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in ss.findall("m:si", NS):
                shared.append("".join(t.text or "" for t in si.iter(t_tag)))

        for idx, s in enumerate(wb.findall(".//m:sheet", NS), 1):
            name = s.attrib["name"]
            state = s.attrib.get("state", "visible")
            rid = s.attrib["{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"]
            target = "xl/" + rel_map[rid].lstrip("/")
            if target.startswith("xl/xl/"):
                target = target[3:]

            root = ET.fromstring(z.read(target))
            xml_rows = root.findall(".//m:sheetData/m:row", NS)

            parsed_raw = []
            for r in xml_rows:
                cells = {}
                max_c = -1
                for c in r.findall("m:c", NS):
                    ci = col_to_idx(c.attrib.get("r", "A1"))
                    ctype = c.attrib.get("t")
                    v_el = c.find("m:v", NS)
                    is_el = c.find("m:is", NS)
                    val = ""
                    if v_el is not None and v_el.text is not None:
                        val = shared[int(v_el.text)] if ctype == "s" else v_el.text
                    elif is_el is not None:
                        val = "".join(te.text or "" for te in is_el.iter(t_tag))
                    cells[ci] = (val, ctype)
                    if ci > max_c:
                        max_c = ci
                parsed_raw.append((cells, max_c))

            if not parsed_raw:
                headers = []
                data_rows = []
            else:
                h_cells, h_max = parsed_raw[0]
                raw_headers = [
                    str(h_cells.get(i, ("", "s"))[0]).strip()
                    for i in range(max(h_max + 1, 0))
                ]
                seen = {}
                headers = []
                for i, h in enumerate(raw_headers):
                    label = h if h else f"col_{i + 1}"
                    if label in seen:
                        seen[label] += 1
                        label = f"{label}_{seen[label]}"
                    else:
                        seen[label] = 1
                    headers.append(label)

                data_rows = []
                for r_cells, r_max in parsed_raw[1:]:
                    if r_max < 0:
                        continue
                    row_obj = {}
                    has_value = False
                    limit = max(len(headers), r_max + 1)
                    for i in range(limit):
                        col_name = headers[i] if i < len(headers) else f"col_{i + 1}"
                        raw_v, ctype = r_cells.get(i, ("", None))
                        cleaned = clean_cell(col_name, raw_v, ctype)
                        if cleaned != "":
                            has_value = True
                            row_obj[col_name] = cleaned
                    if has_value:
                        data_rows.append(row_obj)

            is_render = name in RENDER_SHEETS
            sheets_meta.append(
                {
                    "index": idx,
                    "name": name,
                    "state": state,
                    "isRender": is_render,
                    "headers": headers,
                    "rowCount": len(data_rows),
                }
            )
            if not is_render:
                sheets_data[name] = data_rows
            else:
                sheets_data[name] = {
                    "_kind": "render_snapshot",
                    "rowCount": len(data_rows),
                    "sampleRows": data_rows[:25],
                }

    return {
        "schema": "timex-workbook-extract-v1",
        "sourceFile": xlsx_path.name,
        "sourceSha256": source_sha256,
        "extractedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "sheetCount": len(sheets_meta),
        "sheetsMeta": sheets_meta,
        "sheets": sheets_data,
    }


def main():
    if len(sys.argv) < 3:
        print("Usage: extract_xlsx.py <input.xlsx> <output.json>", file=sys.stderr)
        sys.exit(2)
    src = Path(sys.argv[1])
    dst = Path(sys.argv[2])
    if not src.exists():
        print(f"Input file not found: {src}", file=sys.stderr)
        sys.exit(1)
    bundle = extract_workbook(src)
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_text(json.dumps(bundle, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    total_rows = sum(m["rowCount"] for m in bundle["sheetsMeta"] if not m["isRender"])
    print(
        f"Extracted {bundle['sheetCount']} sheets "
        f"({sum(1 for m in bundle['sheetsMeta'] if not m['isRender'])} operational, "
        f"{total_rows} operational rows) -> {dst} ({dst.stat().st_size:,} bytes) "
        f"sha256={bundle['sourceSha256'][:16]}..."
    )


if __name__ == "__main__":
    main()
