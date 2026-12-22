"""Tests for rag_server.py through the official MCP client over stdio.

    python -m unittest test_server
"""
import contextlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import rag

HERE = Path(__file__).resolve().parent
SERVER = HERE / "rag_server.py"
HAS_MCP = importlib.util.find_spec("mcp") is not None

if HAS_MCP:
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client

    import rag_server

URL187 = "http://192.0.2.187:1234/v1"


@unittest.skipUnless(HAS_MCP, "mcp is not installed (optional extra)")
class ForwardingTest(unittest.IsolatedAsyncioTestCase):
    """Mocked: no database, no subprocess, no network."""

    def start(self, *args, env=None):
        with mock.patch.dict(os.environ, env or {}), \
                mock.patch.object(rag_server, "check_db", return_value="db"), \
                mock.patch.object(rag_server, "build") as build:
            rag_server.main(["--db", "x", *args])
        build.return_value.run.assert_called_once_with("stdio")
        return build

    def test_embed_server_flag_is_forwarded(self):
        self.start("--embed-server", "187").assert_called_once_with("db", URL187)

    def test_default_is_local_and_environment_is_ignored(self):
        self.start(env={"RAG_EMBED_SERVER": "187"}).assert_called_once_with("db", None)

    def test_chat_server_and_unknown_hosts_are_rejected(self):
        for args in (["--chat-server", "187"], ["--embed-server", "10.0.0.1"]):
            with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                self.start(*args)

    async def test_tool_searches_through_the_startup_server_only(self):
        server = rag_server.build("db", URL187)
        hits = [{"source": "C:\\secret\\a.md", "label": "C:\\secret\\a.md", "text": "t"}]
        with mock.patch.object(rag, "search", return_value=hits) as search:
            await server.call_tool("rag_search", {"question": " q "})
        search.assert_called_once_with("db", "q", URL187)


@unittest.skipUnless(HAS_MCP, "mcp is not installed (optional extra)")
class ServerTest(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        root = Path(cls.tmp.name).resolve()
        docs = root / "docs"
        docs.mkdir()
        (docs / "router.md").write_text(
            "# Reset\n\nHold the power button for ten seconds to reset the router.\n", encoding="utf-8")
        (docs / "japanese.md").write_text(
            "# 再起動\n\nルーターを再起動するには電源ボタンを十秒押します。\n", encoding="utf-8")
        cls.db = root / "data.lance"
        with contextlib.redirect_stdout(io.StringIO()):
            assert rag.ingest(cls.db, [docs], None) == 0
        cls.root = str(root)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    async def session(self, action):
        params = StdioServerParameters(command=sys.executable, args=[str(SERVER), "--db", str(self.db)],
                                       cwd=str(HERE))
        async with stdio_client(params) as (read, write):
            async with ClientSession(read, write) as session:
                await session.initialize()
                return await action(session)

    async def search(self, question):
        result = await self.session(lambda s: s.call_tool("rag_search", {"question": question}))
        text = "".join(getattr(item, "text", "") for item in result.content)
        self.assertNotIn(self.root, text)
        self.assertNotIn(self.root.replace("\\", "\\\\"), text)  # JSON-escaped Windows path
        return result, text

    def check_shape(self, data):
        self.assertEqual(set(data), {"results"})
        self.assertLessEqual(len(data["results"]), rag.TOP_K)
        for hit in data["results"]:
            self.assertEqual(set(hit), {"label", "text"})

    async def test_list_tools(self):
        tools = (await self.session(lambda s: s.list_tools())).tools
        self.assertEqual([tool.name for tool in tools], ["rag_search"])
        self.assertIn("untrusted", tools[0].description.lower())
        self.assertEqual(set(tools[0].inputSchema["properties"]), {"question"})

    async def test_english(self):
        result, text = await self.search("how do I reset the router?")
        self.assertFalse(result.isError)
        data = json.loads(text)
        self.check_shape(data)
        self.assertIn("power button", data["results"][0]["text"])
        if result.structuredContent is not None:
            self.assertEqual(result.structuredContent, data)

    async def test_japanese(self):
        result, text = await self.search("電源ボタン")
        self.assertFalse(result.isError)
        data = json.loads(text)
        self.check_shape(data)
        self.assertIn("電源ボタン", data["results"][0]["text"])

    async def test_no_match(self):
        result, text = await self.search("xylophone zebra")
        self.assertFalse(result.isError)
        self.assertEqual(json.loads(text), {"results": []})

    async def test_blank_and_huge_rejected(self):
        for question in ["   ", "x" * 5000]:
            result, _ = await self.search(question)
            self.assertTrue(result.isError)

    def test_bad_db_rejected(self):
        missing = Path(self.root) / "missing.lance"
        run = subprocess.run([sys.executable, str(SERVER), "--db", str(missing)], cwd=HERE,
                             capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=60)
        self.assertNotEqual(run.returncode, 0)
        self.assertEqual(run.stdout, "")
        self.assertFalse(missing.exists())
        self.assertNotIn("Traceback", run.stderr)


if __name__ == "__main__":
    unittest.main()
