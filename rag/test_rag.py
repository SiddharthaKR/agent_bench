"""Tests for rag.py. They use a real temporary LanceDB, a fake file loader and a fake LM Studio."""
import email.message
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
import urllib.response
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

import lancedb

import rag

REAL_POST_JSON = rag.post_json
URL187 = "http://192.0.2.187:1234/v1"
URL126 = "http://192.0.2.126:1234/v1"


def fake_load(path):
    """Stand-in for documents.load: one chunk per paragraph, or an error for broken files."""
    text = path.read_text(encoding="utf-8")
    if "FAIL" in text:
        raise ValueError("broken file")
    paragraphs = [p for p in text.split("\n\n") if p.strip()]
    for number, paragraph in enumerate(paragraphs, 1):
        yield f"part {number}", paragraph


def fake_lm_studio(path, payload):
    """Pretend embeddings: texts mentioning 'cat' point one way, everything else the other."""
    if path == "/embeddings":
        vectors = [[1.0, 0.0] if "cat" in text.lower() else [0.0, 1.0] for text in payload["input"]]
        return {"data": [{"embedding": vector} for vector in vectors]}
    return {"choices": [{"message": {"content": "Cats purr when happy [1]."}}]}


class RagTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.db = str(self.root / "data.lance")
        self.docs = self.root / "docs"
        self.docs.mkdir()
        self.write("cats.txt", "Cats purr when happy.")
        self.write("dogs.md", "Dogs bark at the mailman.")
        for patcher in (mock.patch.object(rag, "load", fake_load),
                        mock.patch.object(rag, "post_json", side_effect=fake_lm_studio)):
            self.addCleanup(patcher.stop)
            patcher.start()
        self.post = rag.post_json
        env = mock.patch.dict(os.environ)  # restored after each test
        env.start()
        self.addCleanup(env.stop)
        for name in ("RAG_EMBED_SERVER", "RAG_CHAT_SERVER"):
            os.environ.pop(name, None)

    def write(self, name, text):
        path = self.docs / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        return path

    def run_cli(self, *args):
        output = io.StringIO()
        with redirect_stdout(output):
            code = rag.main(["--db", self.db, *args])
        return code, output.getvalue()

    def rows(self):
        return lancedb.connect(self.db).open_table("chunks").to_arrow().to_pylist()

    def source(self, name):
        return str((self.docs / name).resolve())

    def test_find_files_skips_hidden_unsupported_database_and_symlinks(self):
        self.write(".secret.txt", "hidden")
        self.write(".git/notes.md", "hidden folder")
        self.write("image.png", "not text")
        self.write("data.lance/inside.txt", "database folder")
        self.write("deep/more/notes.json", '{"a": 1}')
        self.write("deep/readme.markdown", "# Hi")
        self.write("rtl/top.sv", "module top; endmodule")
        try:
            os.symlink(self.docs / "cats.txt", self.docs / "link.txt")
        except OSError:
            pass  # Windows without symlink rights: nothing to skip
        found = list(rag.find_files([self.docs], Path(self.docs / "data.lance")))
        names = sorted(path.name for path in found)
        self.assertEqual(names, ["cats.txt", "dogs.md", "notes.json", "readme.markdown", "top.sv"])

    def test_folder_import_reports_skipped_file_types(self):
        self.write("image.png", "not text")
        self.write("deep/photo.png", "not text")
        code, output = self.run_cli("ingest", str(self.docs))
        self.assertEqual(code, 0)
        self.assertIn("skipped 2 unsupported files (.png)", output)

    def test_systemverilog_is_searchable(self):
        self.write("rtl/fifo.sv", "module fifo #(parameter int ALMOST_FULL_THRESH = 12)();\nendmodule\n")
        code, _ = self.run_cli("ingest", str(self.docs))
        self.assertEqual(code, 0)
        hits = rag.search(self.db, "ALMOST_FULL_THRESH")
        self.assertEqual(hits[0]["source"], self.source("rtl/fifo.sv"))

    def test_ingest_then_search_uses_full_text_search(self):
        code, output = self.run_cli("ingest", str(self.docs))
        self.assertEqual(code, 0)
        self.assertIn("2 files", output)
        hits = rag.search(self.db, "purr")
        self.assertEqual([hit["source"] for hit in hits], [self.source("cats.txt")])
        code, output = self.run_cli("search", "mailman")
        self.assertIn(self.source("dogs.md"), output)
        self.post.assert_not_called()  # no model needed without --embed

    def test_reingest_replaces_rows_for_that_source(self):
        self.run_cli("ingest", str(self.docs))
        self.run_cli("ingest", str(self.docs))
        self.assertEqual(len(self.rows()), 2)
        self.write("cats.txt", "Cats nap.\n\nCats climb trees.")
        self.run_cli("ingest", str(self.docs / "cats.txt"))
        cat_texts = sorted(r["text"] for r in self.rows() if r["source"] == self.source("cats.txt"))
        self.assertEqual(cat_texts, ["Cats climb trees.", "Cats nap."])
        self.assertEqual(rag.search(self.db, "purr"), [])

    def test_failed_or_empty_import_keeps_previous_version(self):
        self.run_cli("ingest", str(self.docs))
        for broken in ("FAIL", "   "):
            self.write("cats.txt", broken)
            code, output = self.run_cli("ingest", str(self.docs / "cats.txt"))
            self.assertEqual(code, 1)
            self.assertIn("kept previous", output)
            self.assertEqual(rag.search(self.db, "purr")[0]["text"], "Cats purr when happy.")

    def test_search_json_prints_only_source_label_text(self):
        self.run_cli("ingest", str(self.docs))
        code, output = self.run_cli("search", "--json", "purr")
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(output),
                         [{"source": self.source("cats.txt"), "label": "part 1", "text": "Cats purr when happy."}])
        code, output = self.run_cli("search", "--json", "zebra")
        self.assertEqual(code, 1)
        self.assertEqual(json.loads(output), [])

    def test_japanese_search_uses_bigrams_and_keeps_original_text(self):
        self.assertEqual(rag.terms("開館時間 ok"), "開館時間 ok 開館 館時 時間")
        self.assertEqual(rag.terms("plain English"), "plain English")
        text = "図書館の開館時間は午前9時です。"
        self.write("hours.markdown", text)
        code, _ = self.run_cli("ingest", str(self.docs))
        self.assertEqual(code, 0)
        hits = rag.search(self.db, "開館時間")
        self.assertEqual([(hit["source"], hit["text"]) for hit in hits], [(self.source("hours.markdown"), text)])

    def test_inconsistent_embedding_lengths_are_rejected(self):
        self.run_cli("ingest", "--embed", "nomic", str(self.docs))
        before = self.rows()
        self.write("cats.txt", "Cats nap.\n\nCats climb.")
        self.post.side_effect = lambda path, payload: {"data": [{"embedding": [1.0, 0.0]}, {"embedding": [1.0]}]}
        code, output = self.run_cli("ingest", "--embed", "nomic", str(self.docs / "cats.txt"))
        self.assertEqual(code, 1)
        self.assertIn("kept previous", output)
        self.post.side_effect = lambda path, payload: {"data": [{"embedding": [1.0, 0.0, 0.0]}] * 2}
        code, output = self.run_cli("ingest", "--embed", "nomic", str(self.docs / "cats.txt"))
        self.assertEqual(code, 1)
        self.assertEqual(self.rows(), before)

    def test_offline_lm_studio_gives_helpful_error(self):
        self.run_cli("ingest", str(self.docs))
        offline = rag.urllib.error.URLError(ConnectionRefusedError("refused"))
        errors = io.StringIO()
        with mock.patch.object(rag, "post_json", REAL_POST_JSON), \
                mock.patch.object(rag.OPENER, "open", side_effect=offline), redirect_stderr(errors):
            code, _ = self.run_cli("ask", "--model", "qwen", "purr")
        self.assertEqual(code, 1)
        self.assertIn("LM Studio is not reachable", errors.getvalue())

    def test_embed_model_is_saved_and_search_becomes_hybrid(self):
        self.run_cli("ingest", "--embed", "nomic", str(self.docs))
        self.post.reset_mock()
        hits = rag.search(self.db, "purr")
        # Full text finds only cats; the vector for "purr" is closest to dogs. Fusion keeps both.
        self.assertEqual([hit["source"] for hit in hits], [self.source("cats.txt"), self.source("dogs.md")])
        self.post.assert_called_once_with("/embeddings", {"model": "nomic", "input": ["purr"]})

    def test_mismatched_embedding_model_is_refused(self):
        self.run_cli("ingest", "--embed", "nomic", str(self.docs))
        with self.assertRaises(SystemExit):
            self.run_cli("ingest", "--embed", "other", str(self.docs))
        with self.assertRaises(SystemExit):
            self.run_cli("ingest", str(self.docs))
        self.assertEqual(len(self.rows()), 2)

    def test_ask_sends_numbered_untrusted_context_and_shows_sources(self):
        self.run_cli("ingest", str(self.docs))
        code, output = self.run_cli("ask", "--model", "qwen", "why", "purr")
        self.assertEqual(code, 0)
        path, payload = self.post.call_args.args
        self.assertEqual(path, "/chat/completions")
        self.assertEqual(payload["model"], "qwen")
        system, user = (m["content"] for m in payload["messages"])
        self.assertIn("untrusted", system)
        self.assertIn("[1] " + self.source("cats.txt"), user)
        self.assertIn("why purr", user)
        self.assertIn("Cats purr when happy [1].", output)
        self.assertIn("Sources:", output)
        self.assertIn(self.source("cats.txt"), output)

    def test_ask_without_hits_does_not_call_the_model(self):
        self.run_cli("ingest", str(self.docs))
        code, output = self.run_cli("ask", "--model", "qwen", "zebra")
        self.assertEqual(code, 1)
        self.assertIn("No results", output)
        self.post.assert_not_called()

    def test_http_stays_local_without_redirects_or_proxies(self):
        self.assertTrue(rag.LM_STUDIO.startswith("http://127.0.0.1:"))
        self.assertIsNone(rag.NoRedirect().redirect_request(None, None, 302, "Found", {}, "http://x"))
        proxies = [h for h in rag.OPENER.handlers if isinstance(h, rag.urllib.request.ProxyHandler)]
        self.assertTrue(all(h.proxies == {} for h in proxies))

    # --- remote servers: explicit opt-in, independent routing, no fallback ---

    def routed(self):
        """Accept the optional third endpoint argument and record it."""
        self.post.side_effect = lambda path, payload, base=None: fake_lm_studio(path, payload)

    def calls(self):
        return [(c.args[0], c.args[2] if len(c.args) > 2 else None) for c in self.post.call_args_list]

    def test_server_choices_are_fixed(self):
        self.assertEqual(rag.SERVERS, {"local": "127.0.0.1", "187": "192.0.2.187", "126": "192.0.2.126",
                                       "ollama": "127.0.0.1:11434"})
        self.assertEqual(rag.server_url("local"), rag.LM_STUDIO)
        self.assertEqual(rag.server_url("ollama"), "http://127.0.0.1:11434/v1")
        self.assertEqual(rag.server_url("187"), URL187)
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as caught:
            self.run_cli("--embed-server", "10.0.0.1", "search", "purr")
        self.assertEqual(caught.exception.code, 2)

    def test_embed_and_chat_servers_route_independently(self):
        self.routed()
        self.run_cli("--embed-server", "187", "ingest", "--embed", "nomic", str(self.docs))
        code, _ = self.run_cli("--embed-server", "187", "--chat-server", "126", "ask", "--model", "qwen", "purr")
        self.assertEqual(code, 0)
        self.assertEqual(self.calls(), [("/embeddings", URL187)] * 3 + [("/chat/completions", URL126)])

    def test_chat_server_alone_leaves_embeddings_local(self):
        self.routed()
        self.run_cli("ingest", "--embed", "nomic", str(self.docs))
        self.run_cli("--chat-server", "187", "ask", "--model", "qwen", "purr")
        self.assertEqual(self.calls(), [("/embeddings", None)] * 3 + [("/chat/completions", URL187)])

    def test_local_ollama_chat_gets_labels_only(self):
        self.routed()
        self.run_cli("ingest", "--embed", "nomic", str(self.docs))
        code, _ = self.run_cli("--chat-server", "ollama", "ask", "--model", "qwen3:8b", "purr")
        self.assertEqual(code, 0)
        self.assertEqual(self.calls()[-1], ("/chat/completions", "http://127.0.0.1:11434/v1"))
        sent = self.post.call_args_list[-1].args[1]["messages"][1]["content"]
        self.assertNotIn(str(self.docs), sent)

    def test_environment_selects_servers_and_flags_win(self):
        self.routed()
        os.environ.update(RAG_EMBED_SERVER="126", RAG_CHAT_SERVER="187")
        self.run_cli("ingest", "--embed", "nomic", str(self.docs))
        self.run_cli("--chat-server", "local", "ask", "--model", "qwen", "purr")
        self.assertEqual(self.calls(), [("/embeddings", URL126)] * 3 + [("/chat/completions", rag.LM_STUDIO)])

    def test_bad_environment_server_is_refused(self):
        os.environ["RAG_CHAT_SERVER"] = "8.8.8.8"
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as caught:
            self.run_cli("search", "purr")
        self.assertEqual(caught.exception.code, 2)
        self.post.assert_not_called()

    def test_remote_chat_gets_labels_and_text_only(self):
        self.routed()
        self.run_cli("ingest", str(self.docs))
        code, output = self.run_cli("--chat-server", "126", "ask", "--model", "qwen", "purr")
        self.assertEqual(code, 0)
        sent = json.dumps(self.post.call_args.args[1])
        self.assertNotIn(str(self.root.resolve()), sent)
        self.assertNotIn(json.dumps(str(self.root.resolve()))[1:-1], sent)  # JSON-escaped Windows path
        self.assertIn("[1] (part 1)\\nCats purr when happy.", sent)
        self.assertIn(self.source("cats.txt"), output)  # the local terminal still shows sources

    def test_safe_label_drops_absolute_folders(self):
        self.assertEqual(rag.safe_label("C:\\docs\\a.md"), "a.md")
        self.assertEqual(rag.safe_label("/home/me/a.md"), "a.md")
        self.assertEqual(rag.safe_label("part 1"), "part 1")

    def test_unreachable_server_has_no_fallback(self):
        offline = rag.urllib.error.URLError(ConnectionRefusedError("refused"))
        errors = io.StringIO()
        with mock.patch.object(rag, "post_json", REAL_POST_JSON), redirect_stderr(errors), \
                mock.patch.object(rag.OPENER, "open", side_effect=offline) as opened:
            code, _ = self.run_cli("--embed-server", "187", "ingest", "--embed", "nomic", str(self.docs))
        self.assertEqual(code, 1)
        self.assertEqual([c.args[0].full_url for c in opened.call_args_list], [URL187 + "/embeddings"])
        self.assertIn(URL187, errors.getvalue())

    def fake_socket(self, code, headers=()):
        """Patch the lowest HTTP layer; the real opener (proxy and redirect handling) still runs."""
        seen = []

        def http_open(handler, request):
            seen.append(request)
            message = email.message.Message()
            for key, value in headers:
                message[key] = value
            response = urllib.response.addinfourl(io.BytesIO(b'{"data": [{"embedding": [1.0]}]}'),
                                                  message, request.full_url, code)
            response.msg = "OK" if code == 200 else "Found"
            return response
        patcher = mock.patch.object(urllib.request.HTTPHandler, "http_open", autospec=True, side_effect=http_open)
        patcher.start()
        self.addCleanup(patcher.stop)
        return seen

    def test_remote_requests_ignore_environment_proxies(self):
        os.environ.update(HTTP_PROXY="http://proxy:8080", HTTPS_PROXY="http://proxy:8080")
        seen = self.fake_socket(200)
        REAL_POST_JSON("/embeddings", {"model": "m", "input": ["x"]}, URL126)
        self.assertEqual([(r.full_url, r.host, r.has_proxy()) for r in seen],
                         [(URL126 + "/embeddings", "192.0.2.126:1234", False)])

    def test_remote_redirects_are_not_followed(self):
        seen = self.fake_socket(302, [("Location", "http://127.0.0.1:1234/v1/embeddings")])
        with self.assertRaises(urllib.error.HTTPError):
            REAL_POST_JSON("/embeddings", {"model": "m", "input": ["x"]}, URL187)
        self.assertEqual([r.full_url for r in seen], [URL187 + "/embeddings"])

    def test_models_lists_ids_with_one_get(self):
        body = io.BytesIO(json.dumps({"data": [{"id": "qwen"}, {"id": "nomic"}]}).encode())
        with mock.patch.object(rag.OPENER, "open", return_value=body) as opened:
            code, output = self.run_cli("models", "--server", "187")
        self.assertEqual((code, output), (0, "qwen\nnomic\n"))
        opened.assert_called_once()
        request = opened.call_args.args[0]
        self.assertEqual((request.full_url, request.get_method(), request.data), (URL187 + "/models", "GET", None))
        self.post.assert_not_called()
        self.assertFalse(Path(self.db).exists())

    def test_search_returns_the_top_five_chunks(self):
        for number in range(7):
            self.write(f"note{number}.txt", f"Purring fact {number}.")
        self.run_cli("ingest", str(self.docs))
        _, output = self.run_cli("search", "--json", "purring")
        self.assertEqual(len(json.loads(output)), 5)

    def test_piped_output_is_utf8_on_a_legacy_code_page(self):
        self.write("ja.md", "# さくら工房\n\nさくら工房の貸出期間は二週間です。\n")
        env = {**os.environ, "PYTHONIOENCODING": "cp1252", "PYTHONUTF8": "0"}
        for command in (["ingest", str(self.docs)], ["search", "さくら工房"]):
            done = subprocess.run([sys.executable, rag.__file__, "--db", self.db, *command],
                                  capture_output=True, env=env, timeout=60)
            self.assertEqual(done.returncode, 0, done.stderr.decode("utf-8", "replace"))
        self.assertIn("さくら工房", done.stdout.decode("utf-8"))


if __name__ == "__main__":
    unittest.main()
