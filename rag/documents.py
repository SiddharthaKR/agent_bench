"""Load ONE document file into (label, text) chunks for retrieval.

Supported: .md/.markdown/.txt (heading labels), .pdf (page citations, needs pypdf),
.json (a list of {text, title}, or the legacy repository export), .sv/.svh/.v/.vh (line ranges).
Every label says where the text came from: file:line, file:first-last, file p.N, or repo@sha:file:lines.
"""
import json
import re
import warnings
from collections.abc import Iterator
from pathlib import Path

CHUNK_SIZE = 1200  # maximum characters per chunk
OVERLAP = 100      # characters repeated between neighbouring chunks
HEADING = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")

Chunk = tuple[str, str]


def chunks(text: str, size: int = CHUNK_SIZE, overlap: int = OVERLAP) -> Iterator[str]:
    """Split text into pieces of at most `size` characters that overlap a little."""
    text = text.strip()
    for start in range(0, max(len(text) - overlap, 1), size - overlap):
        piece = text[start:start + size].strip()
        if piece:
            yield piece


def _emit(label: str, text: str) -> Iterator[Chunk]:
    """Chunk one section; add "[i/n]" to the label when it needed splitting."""
    parts = list(chunks(text))
    for i, part in enumerate(parts, 1):
        yield (f"{label} [{i}/{len(parts)}]" if len(parts) > 1 else label), part


def _text(path: Path) -> Iterator[Chunk]:
    """Markdown or plain text: one section per heading, labelled file:line > H1 > H2."""
    headings: list[str] = []
    section: list[str] = []
    start, in_code = 1, False
    for number, line in enumerate(path.read_text(encoding="utf-8-sig").splitlines(), 1):
        if line.lstrip().startswith(("```", "~~~")):
            in_code = not in_code
        match = None if in_code else HEADING.match(line)
        if match:
            yield from _emit(" > ".join([f"{path.name}:{start}", *headings]), "\n".join(section))
            del headings[len(match[1]) - 1:]  # drop same-level and deeper headings
            headings.append(match[2])
            section, start = [], number
        section.append(line)
    yield from _emit(" > ".join([f"{path.name}:{start}", *headings]), "\n".join(section))


def _code(path: Path) -> Iterator[Chunk]:
    """SystemVerilog or Verilog: whole lines grouped up to CHUNK_SIZE, labelled file:first-last."""
    group: list[str] = []
    start = 1
    lines = path.read_text(encoding="utf-8-sig").splitlines()
    for number, line in enumerate(lines + [None], 1):
        if group and (line is None or len("\n".join(group + [line])) > CHUNK_SIZE):
            yield from _emit(f"{path.name}:{start}-{number - 1}", "\n".join(group))
            group, start = [], number
        if line is not None:
            group.append(line)


def _pdf(path: Path) -> Iterator[Chunk]:
    """PDF: one section per page, labelled file p.N. Warns about pages without text."""
    from pypdf import PdfReader  # imported here so text/JSON work without pypdf

    for number, page in enumerate(PdfReader(path).pages, 1):
        text = page.extract_text() or ""
        if not text.strip():
            warnings.warn(f"{path.name} page {number} has no extractable text (scanned image?)")
            continue
        yield from _emit(f"{path.name} p.{number}", text)


def _join(value) -> str:
    """Legacy fields may be a string or a list of strings."""
    return "; ".join(value) if isinstance(value, list) else str(value or "")


def _json(path: Path) -> Iterator[Chunk]:
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if isinstance(data, list):  # [{"title": ..., "text": ...}, ...]
        for number, item in enumerate(data, 1):
            title = item.get("title") or f"item {number}"
            yield from _emit(f"{path.name} > {title}", item.get("text", ""))
    elif isinstance(data, dict) and ("entries" in data or "principles" in data):
        source = f"{data.get('repository', path.name)}@{str(data.get('sha', '?'))[:12]}"
        for entry in data.get("entries", []):
            where = f"{source} {entry.get('file', '?')}"
            body = [_join(entry.get("summary"))]
            if entry.get("applies"):
                body.append("Applies: " + _join(entry["applies"]))
            if entry.get("notApplies"):
                body.append("Not applies: " + _join(entry["notApplies"]))
            yield from _emit(f"{where} [{entry.get('module')}/{entry.get('id')}]",
                             "\n".join(b for b in body if b))
            for excerpt in entry.get("excerpts", []):
                yield from _emit(f"{where}:{excerpt.get('start')}-{excerpt.get('end')}",
                                 excerpt.get("text", ""))
        for rule in data.get("principles", []):
            yield from _emit(f"{source} principle {rule.get('id')}: {rule.get('title')}",
                             rule.get("text", ""))
    else:
        raise ValueError(f"{path.name}: expected a list of {{text, title}} or a legacy export")


READERS = {".md": _text, ".markdown": _text, ".txt": _text, ".pdf": _pdf, ".json": _json,
           ".sv": _code, ".svh": _code, ".v": _code, ".vh": _code}


def load(path: Path) -> Iterator[Chunk]:
    """Yield (label, text) chunks from one file. Errors appear when you iterate."""
    path = Path(path)
    if not path.is_file():
        raise FileNotFoundError(path)
    reader = READERS.get(path.suffix.lower())
    if reader is None:
        raise ValueError(f"unsupported file type {path.suffix!r}; use {', '.join(READERS)}")
    yield from reader(path)
