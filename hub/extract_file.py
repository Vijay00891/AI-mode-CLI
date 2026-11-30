"""Extract plain text from PDF, DOCX, XLSX and PPTX files.

Called by the local hub for chat attachments. Nothing is executed from the
document; each reader only walks text nodes and cell values. The output is
capped so a large document cannot turn into an enormous search URL.
"""

from __future__ import annotations

import os
import sys

LIMIT = 200_000


def add(parts: list[str], value: str) -> None:
    value = (value or "").strip()
    if value:
        parts.append(value)


def joined(parts: list[str]) -> str:
    return "\n\n".join(parts).strip()[:LIMIT]


def read_pdf(path: str) -> str:
    from pypdf import PdfReader

    reader = PdfReader(path)
    parts: list[str] = []
    for index, page in enumerate(reader.pages, start=1):
        text = page.extract_text() or ""
        if text.strip():
            add(parts, f"## Page {index}\n{text}")
        if sum(len(part) for part in parts) > LIMIT * 2:
            break
    return joined(parts)


def read_docx(path: str) -> str:
    from docx import Document

    document = Document(path)
    parts: list[str] = []
    for paragraph in document.paragraphs:
        add(parts, paragraph.text)
    for table in document.tables:
        for row in table.rows:
            cells = [(cell.text or "").strip() for cell in row.cells]
            add(parts, "\t".join(cells))
    return joined(parts)


def read_xlsx(path: str) -> str:
    from openpyxl import load_workbook

    workbook = load_workbook(path, read_only=True, data_only=True)
    parts: list[str] = []
    try:
        for sheet in workbook.worksheets:
            add(parts, f"## Sheet: {sheet.title}")
            for row in sheet.iter_rows(values_only=True):
                cells = [str(value) for value in row if value is not None and str(value).strip()]
                if cells:
                    add(parts, "\t".join(cells))
                if sum(len(part) for part in parts) > LIMIT * 2:
                    return joined(parts)
    finally:
        workbook.close()
    return joined(parts)


def read_pptx(path: str) -> str:
    from pptx import Presentation

    presentation = Presentation(path)
    parts: list[str] = []
    for index, slide in enumerate(presentation.slides, start=1):
        add(parts, f"## Slide {index}")
        for shape in slide.shapes:
            text = ""
            if getattr(shape, "has_text_frame", False):
                text = shape.text_frame.text
            elif getattr(shape, "has_table", False):
                rows = []
                for row in shape.table.rows:
                    rows.append("\t".join((cell.text or "").strip() for cell in row.cells))
                text = "\n".join(rows)
            add(parts, text)
        if slide.has_notes_slide:
            notes = slide.notes_slide.notes_text_frame.text
            add(parts, notes)
    return joined(parts)


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("usage: extract_file.py <path>")
    path = sys.argv[1]
    if not os.path.isfile(path):
        raise SystemExit("file not found")

    extension = os.path.splitext(path)[1].lower()
    readers = {
        ".pdf": read_pdf,
        ".docx": read_docx,
        ".xlsx": read_xlsx,
        ".pptx": read_pptx,
    }
    reader = readers.get(extension)
    if not reader:
        raise SystemExit(f"unsupported file type: {extension or 'unknown'}")

    try:
        text = reader(path)
    except Exception as error:  # keep the reason visible to the hub
        print(f"{type(error).__name__}: {error}", file=sys.stderr)
        raise SystemExit(1) from error

    if not text.strip():
        print("no extractable text", file=sys.stderr)
        raise SystemExit(2)

    sys.stdout.write(text[:LIMIT])


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    main()
