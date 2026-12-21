import pytest

from corekg_analyser.ir import build_ir, build_plaintext_ir


CONTENT_LIST = [
    {"type": "text", "text": "First paragraph", "page_idx": 0, "bbox": [10, 20, 300, 40]},
    {"type": "text", "text": "Chapter", "text_level": 2, "page_idx": 0, "bbox": [10, 50, 200, 80]},
    {"type": "title", "text": "Paper title", "page_idx": 0},
    {
        "type": "table",
        "table_body": (
            "<table><thead><tr><th>A</th><th>B</th></tr></thead>"
            "<tbody><tr><td>1</td><td>2</td></tr></tbody></table>"
        ),
        "page_idx": 1,
        "bbox": [0, 0, 100, 100],
    },
    {
        "type": "image",
        "img_path": "images/fig1.jpg",
        "image_caption": ["Figure caption", "second"],
        "page_idx": 1,
        "bbox": [1.9, 2.2, 30.7, 40.1],
    },
    {"type": "equation", "text": "E=mc^2", "page_idx": 1},
    {"type": "list", "list_items": ["one", "two"], "page_idx": 0},
    {"type": "header", "text": "Running head", "page_idx": 0},
    {"type": "page_number", "text": "1", "page_idx": 0},
]


def test_blocks_are_ordered_with_continuous_ids():
    ir = build_ir(42, CONTENT_LIST, {"title": "paper.pdf"})

    assert ir["ir_version"] == "1.0"
    assert ir["document_version_id"] == 42
    assert [block["order"] for block in ir["blocks"]] == list(range(1, 10))
    assert [block["id"] for block in ir["blocks"]] == [f"b{index}" for index in range(1, 10)]


def test_block_types_and_text():
    blocks = build_ir(42, CONTENT_LIST, {})["blocks"]

    assert [block["type"] for block in blocks] == [
        "paragraph",
        "heading",
        "heading",
        "table",
        "figure",
        "formula",
        "list",
        "header",
        "unknown",
    ]
    assert blocks[0]["text"] == "First paragraph"
    assert blocks[1]["level"] == 2
    assert blocks[2]["level"] == 1
    assert blocks[3]["text"] == ""
    assert blocks[4]["text"] == ""


def test_location_and_metadata():
    ir = build_ir(
        42,
        CONTENT_LIST,
        {"title": "paper.pdf", "language": "en", "page_count": 3, "partial": True},
    )

    assert ir["blocks"][0]["location"] == {"page": 1, "bbox": [10, 20, 300, 40]}
    # float bbox is truncated to ints, page_idx is 1-based
    assert ir["blocks"][4]["location"] == {"page": 2, "bbox": [1, 2, 30, 40]}
    # missing page/bbox falls back to page 1 and a zero bbox
    assert ir["blocks"][2]["location"] == {"page": 1, "bbox": [0, 0, 0, 0]}

    assert ir["metadata"] == {
        "title": "paper.pdf",
        "language": "en",
        "page_count": 3,
        "parser": "mineru",
        "parser_version": "unknown",
        "partial": True,
    }


def test_table_cells_and_header_rows():
    table = build_ir(42, CONTENT_LIST, {})["blocks"][3]["table"]

    assert table == {"header_rows": 1, "cells": [["A", "B"], ["1", "2"]]}


def test_figure_uri_and_caption():
    figure = build_ir(42, CONTENT_LIST, {})["blocks"][4]["figure"]

    assert figure == {"storage_uri": "images/fig1.jpg", "caption": "Figure caption"}


def test_missing_figure_path_uses_fallback():
    figure = build_ir(42, [{"type": "image", "page_idx": 0}], {})["blocks"][0]["figure"]

    assert figure == {"storage_uri": "images/unknown", "caption": ""}


def test_unparseable_table_falls_back_to_raw_text():
    table = build_ir(42, [{"type": "table", "table_body": "not html"}], {})["blocks"][0]["table"]

    assert table == {"header_rows": 0, "cells": [["not html"]]}


def test_bbox_and_page_are_tolerated_when_broken():
    blocks = build_ir(
        42,
        [
            {"type": "text", "text": "x", "bbox": [10, 20]},
            {"type": "text", "text": "y", "bbox": "nope", "page_idx": -3},
            {"type": "text", "text": "z", "bbox": [300, 10, 20, 40]},
        ],
        {},
    )["blocks"]

    assert [block["location"]["bbox"] for block in blocks] == [
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 0, 0, 0],
    ]
    assert [block["location"]["page"] for block in blocks] == [1, 1, 1]


def test_empty_content_list_is_rejected():
    with pytest.raises(ValueError):
        build_ir(42, [], {})


def test_plaintext_splits_on_blank_lines():
    ir = build_plaintext_ir(7, "\n\nfirst\nline\n\n\nsecond\n\n", {"title": "notes.txt"})

    assert [block["text"] for block in ir["blocks"]] == ["first\nline", "second"]
    assert [block["id"] for block in ir["blocks"]] == ["b1", "b2"]
    assert [block["order"] for block in ir["blocks"]] == [1, 2]
    assert all(block["type"] == "paragraph" for block in ir["blocks"])
    assert all(block["location"] == {"page": 1, "bbox": [0, 0, 0, 0]} for block in ir["blocks"])
    assert ir["metadata"] == {
        "title": "notes.txt",
        "language": "",
        "page_count": 0,
        "parser": "plaintext",
        "parser_version": "1",
        "partial": False,
    }


def test_plaintext_rejects_whitespace_only():
    with pytest.raises(ValueError):
        build_plaintext_ir(7, " \n\n\t\n", {})


def test_plaintext_keeps_single_newlines_inside_one_paragraph():
    ir = build_plaintext_ir(7, "alpha\nbeta", {})

    assert [block["text"] for block in ir["blocks"]] == ["alpha\nbeta"]


def test_plaintext_parses_markdown_headings_and_tables():
    markdown = (
        "# orders\n\n"
        "## Schema\n\n"
        "| Column | Type | Nullable | Primary Key |\n"
        "| --- | --- | --- | --- |\n"
        "| id | integer | false | true |\n"
        "| name | text | true | false |\n\n"
        "## Rows\n\n"
        "| id | name |\n"
        "| --- | --- |\n"
        "| 1 | alpha |\n"
        "| 2 | beta\\|gamma |\n"
    )
    ir = build_plaintext_ir(9, markdown, {})

    blocks = ir["blocks"]
    assert [block["type"] for block in blocks] == [
        "heading",
        "heading",
        "table",
        "heading",
        "table",
    ]
    assert [block["id"] for block in blocks] == ["b1", "b2", "b3", "b4", "b5"]
    assert [block["order"] for block in blocks] == [1, 2, 3, 4, 5]
    assert blocks[0]["level"] == 1 and blocks[0]["text"] == "orders"
    assert blocks[1]["level"] == 2 and blocks[1]["text"] == "Schema"
    assert blocks[2]["text"] == ""
    assert blocks[2]["table"] == {
        "header_rows": 1,
        "cells": [
            ["Column", "Type", "Nullable", "Primary Key"],
            ["id", "integer", "false", "true"],
            ["name", "text", "true", "false"],
        ],
    }
    assert blocks[4]["table"] == {
        "header_rows": 1,
        "cells": [
            ["id", "name"],
            ["1", "alpha"],
            ["2", "beta|gamma"],
        ],
    }
    assert all(
        block["location"] == {"page": 1, "bbox": [0, 0, 0, 0]} for block in blocks
    )


def test_plaintext_markdown_table_unescapes_backslashes_and_stays_paragraph_otherwise():
    table = build_plaintext_ir(9, "| a | b |\n| --- | --- |\n| x\\|y | c\\\\d |", {})
    assert table["blocks"][0]["table"]["cells"][1] == ["x|y", "c\\d"]

    prose = build_plaintext_ir(9, "a | b\nnot a table", {})
    assert [block["type"] for block in prose["blocks"]] == ["paragraph"]
    assert prose["blocks"][0]["text"] == "a | b\nnot a table"
