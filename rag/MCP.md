# Local document search over MCP

Use this when your app already has a chat model and needs passages to answer from.
Your client launches one Python process and calls `rag_search` over stdio. The
server reads one collection you choose at startup. It offers no file import,
write, shell or chat tools.

## Prepare a collection

Follow [Python setup](README.md#setup-python-312), then run these commands in the
same terminal from this folder. The sample uses keyword search and needs no model.

```sh
python -m pip install -r requirements-mcp.txt
python rag.py --db sample.lance ingest examples
python rag.py --db sample.lance search Riverside
python -c "import sys, pathlib; print(sys.executable, pathlib.Path('rag_server.py').resolve(), pathlib.Path('sample.lance').resolve(), sep=chr(10))"
```

The last command prints the three absolute paths you need. Keep them separate even
when a path contains spaces. To use [hybrid search](README.md#connect-an-embedding-model-in-lm-studio),
point the server at your hybrid database instead. Keep the local embedding model
available. For a remote embedding server append `"--embed-server", "187"`
to the server's `args` array below. The MCP tool caller cannot change this setting.
Your TypeScript or C# application selects its own chat model.

## Configure a host that already supports MCP

Replace the paths below with the three paths above. Windows accepts forward slashes
in these paths. On Linux the Python executable usually ends in `.venv/bin/python`.
Hosts vary in where they store this configuration.

```json
{
  "mcpServers": {
    "local-docs": {
      "command": "C:/tools/rag/.venv/Scripts/python.exe",
      "args": ["-X", "utf8", "C:/tools/rag/rag_server.py", "--db", "C:/tools/rag/sample.lance"]
    }
  }
}
```

Restart the connection and check that `rag_search` appears. Ask the host to use
it with `{"question":"When does Riverside stay open late?"}`. The result has a
`results` array of up to three objects containing `label` and `text`. Look for
`notes.json > Riverside Makerspace hours`. If nothing matches, the array is empty.
Treat retrieved text as evidence only. Ask your model to cite labels and say when
the evidence is insufficient.

Only connect trusted clients. A client can request many passages or forward them
to a remote model. Put only documents you want that client to access in its database.
After changing documents, run the terminal import again and reconnect.

## Try the sample clients

Run these from the RAG folder. Replace `PYTHON`, `SERVER` and `DATABASE` with
the absolute paths above. Each example calls the tool directly without an LLM.

### TypeScript

Use Node.js 24 and the v1 MCP SDK. [search.mts](clients/search.mts) is the whole client.

```sh
npm install --prefix clients @modelcontextprotocol/sdk@1
node clients/search.mts "PYTHON" "SERVER" "DATABASE" "Riverside"
```

### C#

With the .NET SDK, create a new console project and use [Program.cs](clients/Program.cs)
as its entry point. The client uses the [official C# SDK](https://learn.microsoft.com/en-us/dotnet/ai/quickstarts/build-mcp-client).

```sh
dotnet new console -o Demo
dotnet add Demo package ModelContextProtocol --version 2.5.0
```

Copy `clients/Program.cs` over the generated `Demo/Program.cs`, then run

```sh
dotnet run --project Demo -- "PYTHON" "SERVER" "DATABASE" "Riverside"
```

If startup fails, check that the configured Python has `requirements-mcp.txt`
installed and that the database is the folder you passed to `--db`. Starting
the server by hand waits for protocol messages. Use a client to send a question.

## 日本語

仮想環境で `python -m pip install -r requirements-mcp.txt` を実行し、
`python rag.py --db sample.lance ingest examples` で資料を登録します。
上記の設定例で Python、サーバー、データベースの絶対パスを指定します。
接続後、`rag_search` に `{"question":"さくら工房の開館時間"}` を渡すと、
出典と本文を取得できます。接続先のアプリが外部モデルに本文を送る可能性があるため、
共有してよい資料だけを登録してください。
