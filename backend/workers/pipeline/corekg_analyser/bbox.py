"""MinerU 0-1000 bbox -> dpi pixels, copied from V2 work_pdf.process_pdf_task_mineru [2/5].

The conversion edits the content_list JSON in place and must never abort a parse:
a broken item, page or PDF is skipped, and the count of converted items is returned.
"""

import json
import os


def _page_dims(pdf_path):
    from pypdf import PdfReader

    reader = PdfReader(pdf_path)
    return [(float(p.mediabox.width), float(p.mediabox.height)) for p in reader.pages]


def convert_bbox_to_dpi(json_path, pdf_path, export_dpi=300) -> int:
    """Convert every valid item bbox to export_dpi pixels; return how many changed."""
    if not json_path or not pdf_path:
        return 0
    if not os.path.exists(json_path) or not os.path.exists(pdf_path):
        return 0

    try:
        page_dims = _page_dims(pdf_path)
        with open(json_path, "r", encoding="utf-8") as file:
            content_list = json.load(file)
    except Exception:
        return 0

    if not isinstance(content_list, list):
        return 0

    px_per_pt = export_dpi / 72.0
    converted = 0
    for item in content_list:
        if not isinstance(item, dict):
            continue
        bbox = item.get("bbox")
        page = item.get("page_idx", 0)
        if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
            continue
        if not isinstance(page, int) or isinstance(page, bool):
            continue
        if page < 0 or page >= len(page_dims):
            continue
        try:
            page_width, page_height = page_dims[page]
            scale_x, scale_y = page_width / 1000, page_height / 1000
            item["bbox"] = [
                int(bbox[0] * scale_x * px_per_pt),
                int(bbox[1] * scale_y * px_per_pt),
                int(bbox[2] * scale_x * px_per_pt),
                int(bbox[3] * scale_y * px_per_pt),
            ]
        except Exception:
            continue
        converted += 1

    try:
        with open(json_path, "w", encoding="utf-8") as file:
            json.dump(content_list, file, ensure_ascii=False, indent=2)
    except Exception:
        return 0
    return converted
