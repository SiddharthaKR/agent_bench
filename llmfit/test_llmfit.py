"""Tests for llmfit. Run: python -m unittest test_llmfit (from the llmfit folder). No network needed."""
import io
import json
import tempfile
import unittest
import urllib.error
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import llmfit as L


def fake_urlopen(handler):
    """Patch urlopen so each call runs handler(url) -> bytes, or raises."""
    class Resp(io.BytesIO):
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

    return mock.patch.object(L.urllib.request, "urlopen", lambda req, timeout=None: Resp(handler(req.full_url)))


def client():
    with mock.patch.object(L, "CACHE_FILE", Path(tempfile.gettempdir()) / "llmfit-test-missing.json"):
        return L.HFClient(refresh=True)


class HFFailureWarning(unittest.TestCase):
    def test_no_warning_when_requests_succeed(self):
        hf = client()
        with fake_urlopen(lambda url: b'{"ok": 1}'):
            self.assertEqual(hf.get("https://huggingface.co/api/models/a/b"), {"ok": 1})
        self.assertIsNone(L.hf_warning(hf))

    def test_network_errors_are_counted_with_reason(self):
        hf = client()

        def down(url):
            raise urllib.error.URLError("getaddrinfo failed")

        with fake_urlopen(down):
            for i in range(3):
                self.assertIsNone(hf.get(f"https://huggingface.co/api/models/a/m{i}"))
        msg = L.hf_warning(hf)
        self.assertIn("Hugging Face unreachable", msg)
        self.assertIn("3 requests failed", msg)
        self.assertIn("getaddrinfo failed", msg)

    def test_missing_or_gated_repos_are_not_failures(self):
        hf = client()

        def missing(url):
            raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)

        with fake_urlopen(missing):
            self.assertIsNone(hf.get("https://huggingface.co/api/models/nobody/nothing"))
        self.assertIsNone(L.hf_warning(hf))

    def test_server_errors_and_non_json_replies_are_failures(self):
        hf = client()
        replies = iter([urllib.error.HTTPError("u", 503, "Service Unavailable", {}, None),
                        b"<html>proxy login</html>"])

        def flaky(url):
            r = next(replies)
            if isinstance(r, Exception):
                raise r
            return r

        with fake_urlopen(flaky):
            hf.get("https://huggingface.co/api/models/a/x")
            hf.get("https://huggingface.co/api/models/a/y")
        msg = L.hf_warning(hf)
        self.assertIn("2 requests failed", msg)

    def test_offline_mode_gives_no_warning(self):
        with mock.patch.object(L, "CACHE_FILE", Path(tempfile.gettempdir()) / "llmfit-test-missing.json"):
            hf = L.HFClient(offline=True)
        self.assertIsNone(hf.get("https://huggingface.co/api/models/a/b"))
        self.assertIsNone(L.hf_warning(hf))

    def test_html_report_shows_the_warning(self):
        specs = {"os": "Linux", "arch": "x86_64", "cpu": "", "ram": 0, "unified": False, "gpus": [],
                 "budget": 1, "notes": []}
        args = SimpleNamespace(overhead=1.0, bits=4, ctx=32768, kv_bits=16, parallel=1)
        with tempfile.TemporaryDirectory() as d:
            out = Path(d) / "r.html"
            L.write_html(out, [], specs, "gguf", args, hf_warn="Hugging Face unreachable: 5 requests failed (x)")
            html = out.read_text(encoding="utf-8")
        data = json.loads(html.split("const D=", 1)[1].split(";const GB", 1)[0])
        self.assertEqual(data["hf_warning"], "Hugging Face unreachable: 5 requests failed (x)")
        self.assertIn('id="hfwarn"', html)


if __name__ == "__main__":
    unittest.main()
