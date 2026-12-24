"""MinerU content_list -> V3 Document IR (packages/contracts/src/ir/document-ir.ts)."""

import re
from html.parser import HTMLParser

IR_VERSION = "1.0"

_PAGE_TYPES = {"header": "header", "footer": "footer", "page_number": "unknown"}


def build_ir(document_version_id, content_list, metadata):
    """Build an IR dict; raises ValueError when the input yields no blocks."""
    if not isinstance(content_list, list):
        raise ValueError("content_list must be a list")

    blocks = []
    for item in content_list:
        if not isinstance(item, dict) or not item:
            continue
        blocks.append(_block(item))
    if not blocks:
        raise ValueError("content_list produced no blocks")

    for index, block in enumerate(blocks, start=1):
        block["id"] = f"b{index}"
        block["order"] = index

    return {
        "ir_version": IR_VERSION,
        "document_version_id": int(document_version_id),
        "metadata": _metadata(metadata, "mineru"),
        "blocks": blocks,
    }


_MD_HEADING = re.compile(r"^(#{1,6})[ \t]+(.*?)[ \t]*$")
_MD_SEPARATOR = re.compile(r"^:?-{3,}:?$")


def build_plaintext_ir(document_version_id, text, metadata=None):
    """Parse txt/md into paragraphs, headings and Markdown tables."""
    raw = "" if text is None else str(text)
    blocks = _plaintext_blocks(raw)
    if not blocks:
        raise ValueError("text has no content")

    for index, block in enumerate(blocks, start=1):
        block["id"] = f"b{index}"
        block["order"] = index

    source = dict(metadata or {})
    source.pop("parser", None)
    source.pop("parser_version", None)
    return {
        "ir_version": IR_VERSION,
        "document_version_id": int(document_version_id),
        "metadata": _metadata(source, "plaintext", "1"),
        "blocks": blocks,
    }


def _plaintext_blocks(raw):
    lines = raw.splitlines()
    blocks = []
    index = 0
    while index < len(lines):
        line = lines[index]
        if line.strip() == "":
            index += 1
            continue
        heading = _md_heading(line)
        if heading is not None:
            level, heading_text = heading
            blocks.append(
                {
                    "type": "heading",
                    "text": heading_text,
                    "level": level,
                    "location": _plaintext_location(),
                }
            )
            index += 1
            continue
        table = _md_table(lines, index)
        if table is not None:
            cells, next_index = table
            blocks.append(
                {
                    "type": "table",
                    "text": "",
                    "location": _plaintext_location(),
                    "table": {"header_rows": 1, "cells": cells},
                }
            )
            index = next_index
            continue
        paragraph = []
        while index < len(lines):
            candidate = lines[index]
            if candidate.strip() == "":
                break
            if paragraph and (
                _md_heading(candidate) is not None or _md_table(lines, index) is not None
            ):
                break
            paragraph.append(candidate)
            index += 1
        content = "\n".join(paragraph).strip()
        if content:
            blocks.append(
                {
                    "type": "paragraph",
                    "text": content,
                    "location": _plaintext_location(),
                }
            )
    return blocks


def _plaintext_location():
    return {"page": 1, "bbox": [0, 0, 0, 0]}


def _md_heading(line):
    match = _MD_HEADING.match(line.strip())
    if not match or match.group(2).strip() == "":
        return None
    return len(match.group(1)), match.group(2).strip()


def _md_table(lines, start):
    if start + 1 >= len(lines):
        return None
    header = _md_row(lines[start])
    separator = _md_row(lines[start + 1])
    if header is None or not header or separator is None or not separator:
        return None
    if not all(_MD_SEPARATOR.match(cell) for cell in separator):
        return None
    rows = [header]
    index = start + 2
    while index < len(lines):
        if lines[index].strip() == "":
            break
        row = _md_row(lines[index])
        if row is None:
            break
        rows.append(row)
        index += 1
    return rows, index


def _md_row(line):
    text = line.strip()
    if "|" not in text:
        return None
    if text.startswith("|"):
        text = text[1:]
    if _ends_with_unescaped_pipe(text):
        text = text[:-1]
    cells = []
    current = []
    escaped = False
    for char in text:
        if escaped:
            if char in ("|", "\\"):
                current.append(char)
            else:
                current.extend(("\\", char))
            escaped = False
        elif char == "\\":
            escaped = True
        elif char == "|":
            cells.append("".join(current).strip())
            current = []
        else:
            current.append(char)
    if escaped:
        current.append("\\")
    cells.append("".join(current).strip())
    return cells


def _ends_with_unescaped_pipe(text):
    if not text.endswith("|"):
        return False
    backslashes = 0
    index = len(text) - 2
    while index >= 0 and text[index] == "\\":
        backslashes += 1
        index -= 1
    return backslashes % 2 == 0


def _block(item):
    item_type = _text(item.get("type")).lower()
    location = {
        "page": _page(item.get("page_idx")),
        "bbox": _bbox(item.get("bbox")),
    }
    text = _text(item.get("text"))

    if item_type == "text":
        level = _level(item.get("text_level"))
        if level:
            return {
                "type": "heading",
                "text": text,
                "level": level,
                "location": location,
            }
        return {"type": "paragraph", "text": text, "location": location}

    if item_type == "title":
        return {
            "type": "heading",
            "text": text,
            "level": _level(item.get("text_level")) or 1,
            "location": location,
        }

    if item_type == "table":
        cells, header_rows = _table(item)
        return {
            "type": "table",
            "text": "",
            "location": location,
            "table": {"header_rows": header_rows, "cells": cells},
        }

    if item_type in ("image", "chart"):
        return {
            "type": "figure",
            "text": "",
            "location": location,
            "figure": {
                "storage_uri": _text(item.get("img_path")) or "images/unknown",
                "caption": _first_string(item.get("image_caption")),
            },
        }

    if item_type == "equation":
        return {
            "type": "formula",
            "text": text or _text(item.get("latex")),
            "location": location,
        }

    if item_type == "list":
        return {
            "type": "list",
            "text": text or _list_text(item.get("list_items")),
            "location": location,
        }

    block_type = _PAGE_TYPES.get(item_type, "unknown")
    return {"type": block_type, "text": text, "location": location}


def _metadata(metadata, default_parser, default_parser_version="unknown"):
    source = metadata if isinstance(metadata, dict) else {}
    try:
        page_count = max(0, int(source.get("page_count", 0)))
    except (TypeError, ValueError):
        page_count = 0
    return {
        "title": _text(source.get("title")),
        "language": _text(source.get("language")),
        "page_count": page_count,
        "parser": _text(source.get("parser")) or default_parser,
        "parser_version": _text(source.get("parser_version")) or default_parser_version,
        "partial": bool(source.get("partial", False)),
    }


def _text(value):
    if value is None:
        return ""
    return str(value).strip()


def _list_text(value):
    if isinstance(value, list):
        return "\n".join(str(entry).strip() for entry in value if _text(entry))
    return _text(value)


def _first_string(value):
    if isinstance(value, list):
        for entry in value:
            text = _text(entry)
            if text:
                return text
        return ""
    return _text(value)


def _level(value):
    try:
        level = int(value)
    except (TypeError, ValueError):
        return 0
    return level if level > 0 else 0


def _page(value):
    try:
        page = int(value) + 1
    except (TypeError, ValueError):
        return 1
    return max(1, page)


def _bbox(value):
    if isinstance(value, (list, tuple)) and len(value) == 4:
        try:
            x1, y1, x2, y2 = (int(number) for number in value)
        except (TypeError, ValueError):
            return [0, 0, 0, 0]
        if x1 <= x2 and y1 <= y2:
            return [x1, y1, x2, y2]
    return [0, 0, 0, 0]


class _TableParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows = []
        self.header_rows = 0
        self._row = None
        self._cell = None
        self._in_thead = False

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self._row = []
        elif tag in ("td", "th"):
            if self._row is None:
                self._row = []
            self._cell = []
        elif tag == "thead":
            self._in_thead = True

    def handle_endtag(self, tag):
        if tag in ("td", "th"):
            if self._row is not None and self._cell is not None:
                cell = re.sub(r"\s+", " ", "".join(self._cell)).strip()
                self._row.append(cell)
            self._cell = None
        elif tag == "tr":
            if self._row:
                self.rows.append(self._row)
            self._row = None
            if self._in_thead:
                self.header_rows += 1
        elif tag == "thead":
            self._in_thead = False

    def handle_data(self, data):
        if self._cell is not None:
            self._cell.append(data)


def _table(item):
    html = item.get("table_body")
    if isinstance(html, str) and html.strip():
        parser = _TableParser()
        try:
            parser.feed(html)
            parser.close()
        except Exception:
            parser.rows = []
        if parser.rows:
            header_rows = min(parser.header_rows, len(parser.rows))
            return parser.rows, header_rows

    raw = _text(item.get("text")) or (html.strip() if isinstance(html, str) else "")
    return [[raw]], 0
