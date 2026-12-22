"""Tests for documents.load. Run with: python -m unittest test_documents"""
import json
import tempfile
import unittest
from pathlib import Path

import documents

try:
    import pypdf
except ImportError:
    pypdf = None


def make_pdf(path: Path, pages: list[str]) -> None:
    """Write a real PDF with one Helvetica text line per page ("" = blank page)."""
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

    writer = PdfWriter()
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    })
    for text in pages:
        page = writer.add_blank_page(612, 792)
        if text:
            page[NameObject("/Resources")] = DictionaryObject(
                {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})})
            stream = DecodedStreamObject()
            stream.set_data(f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode("latin-1"))
            page.replace_contents(stream)
    with open(path, "wb") as f:
        writer.write(f)


class LoadTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def write(self, name: str, content: str) -> Path:
        path = self.dir / name
        path.write_text(content, encoding="utf-8")
        return path

    def test_markdown_heading_labels(self):
        path = self.write("notes.md", "# Intro\nhello\n## Setup\nrun it\n# Next\nbye\n")
        labels = [label for label, _ in documents.load(path)]
        self.assertEqual(labels, ["notes.md:1 > Intro", "notes.md:3 > Intro > Setup",
                                  "notes.md:5 > Next"])

    def test_hash_inside_code_fence_is_not_a_heading(self):
        path = self.write("code.md", "# Real\n```\n# comment\n```\n")
        self.assertEqual([label for label, _ in documents.load(path)], ["code.md:1 > Real"])

    def test_plain_text_uses_file_name(self):
        path = self.write("plain.txt", "just some text\n")
        self.assertEqual(list(documents.load(path)), [("plain.txt:1", "just some text")])

    def test_systemverilog_line_range_labels(self):
        path = self.write("fifo.sv", "// Sync FIFO\nmodule fifo #(parameter int DEPTH = 16)();\nendmodule\n")
        [(label, text)] = documents.load(path)
        self.assertEqual(label, "fifo.sv:1-3")
        self.assertIn("DEPTH = 16", text)

    def test_long_verilog_splits_on_line_boundaries(self):
        lines = [f"assign w{i} = a{i} & b{i};  // gate {i}" for i in range(120)]
        path = self.write("gates.v", "\n".join(lines) + "\n")
        parts = list(documents.load(path))
        self.assertGreater(len(parts), 1)
        self.assertTrue(all(len(text) <= documents.CHUNK_SIZE for _, text in parts))
        self.assertEqual(parts[0][0].split(":")[1].split("-")[0], "1")
        self.assertEqual(parts[-1][0].split("-")[-1], "120")
        self.assertEqual("\n".join(text for _, text in parts), "\n".join(lines))

    def test_japanese_markdown(self):
        path = self.write("ja.md", "# 概要\nこれは日本語の文書です。\n")
        [(label, text)] = documents.load(path)
        self.assertEqual(label, "ja.md:1 > 概要")
        self.assertIn("日本語の文書", text)

    def test_long_japanese_text_is_chunked(self):
        path = self.write("long.txt", "あいうえお" * 600)  # 3000 characters
        chunks = list(documents.load(path))
        self.assertGreater(len(chunks), 1)
        self.assertTrue(all(len(text) <= documents.CHUNK_SIZE for _, text in chunks))
        self.assertEqual(chunks[0][0], f"long.txt:1 [1/{len(chunks)}]")

    def test_chunks_overlap(self):
        parts = list(documents.chunks("abcdefghij" * 300))
        self.assertTrue(all(len(p) <= documents.CHUNK_SIZE for p in parts))
        n = documents.OVERLAP
        self.assertEqual(parts[0][-n:], parts[1][:n])
        self.assertEqual(list(documents.chunks("   ")), [])

    @unittest.skipIf(pypdf is None, "pypdf not installed")
    def test_pdf_page_citations_and_empty_page_warning(self):
        path = self.dir / "doc.pdf"
        make_pdf(path, ["Hello PDF page one", "", "Third page text"])
        with self.assertWarns(UserWarning) as caught:
            chunks = list(documents.load(path))
        self.assertIn("page 2", str(caught.warning))
        self.assertEqual([label for label, _ in chunks], ["doc.pdf p.1", "doc.pdf p.3"])
        self.assertIn("Hello PDF page one", chunks[0][1])

    def test_json_list(self):
        path = self.write("items.json", json.dumps(
            [{"title": "日本", "text": "東京は首都です。"}, {"text": "untitled"}], ensure_ascii=False))
        self.assertEqual(list(documents.load(path)), [
            ("items.json > 日本", "東京は首都です。"), ("items.json > item 2", "untitled")])

    def test_json_legacy(self):
        data = {
            "repository": "org/repo", "sha": "0123456789abcdef",
            "entries": [{"module": "core", "id": "E1", "file": "src/a.py", "summary": "Does A.",
                         "applies": ["when x"], "notApplies": "when y",
                         "excerpts": [{"start": 10, "end": 12, "text": "def a(): pass"}]}],
            "principles": [{"id": "P1", "title": "Be clear", "text": "Prefer clarity."}],
        }
        path = self.write("legacy.json", json.dumps(data))
        self.assertEqual(list(documents.load(path)), [
            ("org/repo@0123456789ab src/a.py [core/E1]",
             "Does A.\nApplies: when x\nNot applies: when y"),
            ("org/repo@0123456789ab src/a.py:10-12", "def a(): pass"),
            ("org/repo@0123456789ab principle P1: Be clear", "Prefer clarity."),
        ])

    def test_bad_inputs(self):
        with self.assertRaises(ValueError):
            list(documents.load(self.write("x.csv", "a,b")))
        with self.assertRaises(ValueError):
            list(documents.load(self.write("bad.json", '{"other": 1}')))
        with self.assertRaises(FileNotFoundError):
            list(documents.load(self.dir / "missing.md"))


if __name__ == "__main__":
    unittest.main()
