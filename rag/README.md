# Small local RAG

[Code walkthrough](CODE-GUIDE.md) · [MCP for TypeScript and C#](MCP.md) · [日本語](#日本語クイックスタート)

Put your own files into a small local database, search them from the terminal, and
ask a model on your computer or a selected LM Studio server to answer from them.

## Setup (Python 3.12)

Open a terminal in this folder. Choose the commands for your operating system.

**Windows PowerShell**

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
```

**Linux**

```bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

## Quick start

```bash
python rag.py ingest examples                  # read the sample files into ./data.lance
python rag.py search Riverside                 # top 5 matching pieces of text
python rag.py search --json "Riverside"        # full passages for another program
python rag.py ask --model YOUR_CHAT_ID "When is the Riverside Makerspace open late?"
```

By default, `ask` uses LM Studio at `http://127.0.0.1:1234/v1`.
Replace `YOUR_CHAT_ID` with the exact chat model ID.

## Choose LM Studio servers

You can run embeddings and chat on different machines. Skip this section for local use.
Choose a server first, then copy the model ID from that server's list.
Listing models sends no document text.

| Server name | Base URL |
| --- | --- |
| `local` (default) | `http://127.0.0.1:1234/v1` |
| `187` | `http://192.0.2.187:1234/v1` |
| `126` | `http://192.0.2.126:1234/v1` |
| `ollama` | `http://127.0.0.1:11434/v1` (Ollama on this computer) |

This copy uses reserved example addresses in the 192.0.2.x range for both
remote servers. To use your own network, replace those examples with your
LM Studio hosts in `rag.py` and the corresponding test fixtures. Local use needs no edits.

```sh
python rag.py models --server local
python rag.py models --server 187
python rag.py models --server 126
```

For example, use server `187` for embeddings and `126` for chat.
Replace both model IDs with the IDs returned above.

```sh
python rag.py --db team.lance --embed-server 187 ingest --embed "YOUR_EMBED_ID" examples
python rag.py --db team.lance --embed-server 187 search Riverside
python rag.py --db team.lance --embed-server 187 --chat-server 126 ask --model "YOUR_CHAT_ID" "When is Riverside open late?"
```

Ollama serves chat models through the same API. With Ollama running on this computer,
use `python rag.py --chat-server ollama ask --model qwen3:8b "..."`. Like the remote
servers, it receives passage labels without folder paths.
You can swap the servers or select the same one for both roles. For keyword-only
search with remote chat, use `python rag.py --chat-server 126 ask --model "YOUR_CHAT_ID" Riverside`
after the quick start. The database remembers the embedding model ID. Pass the
embedding server again when searching so that the same model and weights are used.
For the terminal CLI, you can also set `RAG_EMBED_SERVER` and `RAG_CHAT_SERVER`.
The MCP server uses its explicit startup argument instead.
If a server is unreachable, check the network, firewall and LM Studio server settings.
The client does not retry your data on a different host.

## Connect an embedding model in LM Studio

An **embedding model** converts passages and questions into lists of numbers so
LanceDB can find similar meanings. A **chat model** writes the answer. You can
test hybrid search with just the embedding model.

### 1. Start the local server and find the model ID

1. In LM Studio, search for a text embedding model, for example `nomic-embed-text-v1.5`.
   Download and load a compatible version. For Japanese documents, choose a multilingual model.
2. Open **Developer** and start the [local server](https://lmstudio.ai/docs/developer/core/server)
   on port `1234` on the same computer as this script. The script uses
   `http://127.0.0.1:1234/v1` and sends no API key.
3. Open [the model list](http://127.0.0.1:1234/v1/models) in a browser or run this
   command in PowerShell or a Linux terminal.

```bash
python rag.py models --server local
```

Copy the embedding model's exact `id` in place of `YOUR_EMBED_ID` below.
The [model list](https://lmstudio.ai/docs/developer/openai-compat/models) shows
available IDs. The next step checks whether the chosen model can actually embed text.

### 2. Test the connection

Replace the placeholder before running this command. It sends one short string
to the [embeddings endpoint](https://lmstudio.ai/docs/developer/openai-compat/embeddings).

```bash
python -c "from rag import embed; print('Vector length', len(embed('YOUR_EMBED_ID', ['hello'])[0]))"
```

A positive vector length means the server returned an embedding. The number depends on the model.

### 3. Build a separate hybrid database and search it

```bash
python rag.py --db hybrid.lance ingest --embed "YOUR_EMBED_ID" examples
python rag.py --db hybrid.lance search Riverside
python rag.py --db hybrid.lance search --json "Where can I collect reserved tools?"
```

Look for the Riverside entry in the results. Replace `examples` with your own folder
when ready. Repeat `--embed` with the same ID for every additional import.
Search reads the ID from the database and embeds each question automatically.
Keep the embedding server available even after ingestion.

### 4. Ask a question with citations

Make a chat model available on the same server. Use its separate ID for `--model`.

```bash
python rag.py --db hybrid.lance ask --model "YOUR_CHAT_ID" "When does Riverside stay open late?"
```

Check the answer against `examples/notes.json`. Riverside stays open until 22:00
on the first Wednesday of each month.

**Troubleshooting**

- **Connection refused** — check that the server is running on this machine on port 1234.
- **401** — the server requires authentication. This example has no API key support.
- **Model error** — check the ID and that the model supports embeddings or chat as appropriate.
- **Database refuses the model** — choose a fresh `--db` folder and ingest again.
  Switching embedding models or upgrading a keyword-only database requires rebuilding the vectors.
- **Unexpected keyword-only results** — put `--db hybrid.lance` before every command.
  Omitting it selects the default `data.lance` database.

## Architecture

```mermaid
flowchart TD
    subgraph ADD["Add files: rag.py ingest"]
        F["Markdown, text, PDF, JSON, SystemVerilog, Verilog"] --> S["documents.py: split into passages with citations"]
        S --> E1["Embedding model, optional"]
    end
    S --> DB[("LanceDB folder on your disk")]
    E1 -->|"vectors"| DB
    subgraph FIND["Find passages: search"]
        Q["Question"] --> KW["Keyword search, top 10"]
        Q --> VS["Meaning search, top 10, optional"]
        KW --> FU["Merge rankings, keep the best 5"]
        VS --> FU
    end
    DB --> KW
    DB --> VS
    FU --> T["rag.py search: passages in the terminal"]
    FU --> A["rag.py ask: chat model writes an answer with sources"]
    FU --> X["rag_server.py: MCP tool for other apps"]
```

- Keyword search needs no model. The two optional boxes are used only when you ingest with `--embed`.
- Files, passages and vectors stay in the database folder. Text leaves your computer only if you choose a remote server.
- [CODE-GUIDE.md](CODE-GUIDE.md) follows the same path through the code.

## How results are ranked

- Your files are cut into pieces of up to 1200 characters (with a small overlap).
- Normal search scores each piece by your words: rare words that appear often in a piece count most.
- Hybrid search makes two top-10 lists, one by words and one by meaning, then merges them:
  a piece that is near the top of either list moves up. The best 5 pieces are shown.

## Files you can add

Run `python rag.py ingest "my notes.md" manual.pdf articles/` with your own paths.
Use separate `--db` folders for different collections. Keyword search works without a model.
Run `python -m unittest discover` to check the installation.

- `.md`, `.markdown`, `.txt`: split by headings. Folders are read recursively; hidden files are skipped.
- `.pdf`: one section per page. Only real text works; scanned pages (images) are skipped with a warning.
- `.sv`, `.svh`, `.v`, `.vh`: SystemVerilog and Verilog, cut on whole lines and labelled with
  line ranges such as `sync_fifo.sv:1-30`. Comments and code are searched as written.
- Unsupported files inside a folder are counted, for example `skipped 2 unsupported files (.png)`.
- `.json`: a list of `{"title": ..., "text": ...}`. To bring in data from a database you already
  have, export its rows into this shape, for example:

```json
[{"title": "Riverside tool library checkout", "text": "Reserve tools online up to 48 hours ahead..."}]
```

You can also import a JSON reference index with `repository`, `sha`, `entries`
and `principles`. The reader keeps the source revision and excerpt line numbers.
For a custom database, export a JSON list as above or add a reader to `documents.py`
that yields `(label, text)` pairs.

## Citations

Every piece keeps a label saying where it came from: `guide.md:12 > Setup > Install`,
`manual.pdf p.3`, `uart_tx.sv:1-28`, or `notes.json > Riverside Makerspace hours`. Long sections get `[2/3]`.
`ask` tells the model to cite like `[1]` and lists the sources after the answer.

## Connect a TypeScript or C# app with MCP

The app launches a local Python process over standard input and output (stdio).
No HTTP server or Python bindings are needed in your app. The app supplies its own
chat model. See [MCP setup and client examples](MCP.md).

## Use it from your own tool

Command line: run `python rag.py search --json "your question"` and read the output, a JSON
array of objects with `source` (file path), `label` and `text`. Exit code is 1 when nothing matched.

Python: put this folder on `sys.path`, then:

```python
import sys
sys.path.insert(0, "path/to/this/folder")
from rag import search
for hit in search("data.lance", "Riverside"):   # list of dicts (may also hold score fields)
    print(hit["source"], hit["label"], hit["text"][:80])
```

## Measured results

Measured on 2026-12-22 on 20 questions about 16 small, made-up FPGA files (78 passages), 17 of them answerable.
Models: `text-embedding-bge-m3` for embeddings and `qwen3:8b` for chat.

| | Result |
| --- | --- |
| Right passage in the 5 returned, keyword search | 14 of 17 |
| Right passage in the 5 returned, hybrid search | 17 of 17 |
| Hybrid answers with the main point right | 17 of 17 |
| Unanswerable questions where the model said it did not know | 3 of 3 |

This is one run on a small set, and the answers were judged by reading them. The number of passages was
chosen using the same questions, so expect lower scores on your own files. Large PDFs, tables and scanned
pages were not tested. Always check the cited source for pins, limits and constraints.

## Limits

- Re-running `ingest` on a file replaces its old pieces. If a file fails to read, its old version stays.
- Deleted files stay in the database, and a moved file is added again under its new path.
  To clean up, delete the `.lance` folder and ingest again.
- Changing the embedding model needs a new `--db`.
- Built for small collections: only the top 5 pieces are used, and the search index is rebuilt on every ingest.
- Japanese keyword search also matches adjacent character pairs. Check the returned passages for relevance.

## Privacy and sharing

- The database folder (`data.lance`) holds a full copy of your text and the full path of each file.
- Embedding sends document chunks during import and questions during search to the
  selected embedding server. Chat sends questions and retrieved passages to the
  selected chat server. Use only trusted networks and approved data. HTTP is unencrypted.
- To share safely, share the original files (only ones you may share) and let others run `ingest`.
  Do not share the `.lance` folder or copied `ask` output if your file paths or text are private.

## 日本語クイックスタート

```bash
pip install -r requirements.txt
python rag.py ingest examples
python rag.py search "さくら工房"
python rag.py ask --model YOUR_CHAT_ID "さくら工房の貸出期間は？"
```

既定の接続先はローカルの LM Studio（127.0.0.1:1234）です。
サーバー利用時は `python rag.py models --server 187` などでモデル ID を確認します。
`--embed-server 187 --chat-server 126` のように用途ごとに選択できます。
このコンピューターの Ollama でチャットする場合は `--chat-server ollama --model qwen3:8b` を指定します。
SystemVerilog と Verilog（`.sv`、`.svh`、`.v`、`.vh`）も行範囲付きの出典（例 `sync_fifo.sv:1-30`）で登録できます。
登録時には資料の本文、検索時には質問、回答生成時には質問と検索結果がそれぞれの接続先に送信されます。

ハイブリッド検索では、LM Studio で日本語対応の埋め込みモデルを読み込み、Developer でサーバーを起動します。
[モデル一覧](http://127.0.0.1:1234/v1/models) で埋め込みモデルの ID を確認し、
上記の接続テストでベクトル長が正の数になることを確認してください。

```bash
python rag.py --db hybrid.lance ingest --embed "YOUR_EMBED_ID" examples
python rag.py --db hybrid.lance search "さくら工房の開館時間"
python rag.py --db hybrid.lance ask --model "YOUR_CHAT_ID" "さくら工房の貸出期間は？"
```

検索時にも埋め込みモデルが必要です。`--model` にはチャットモデルの ID を指定します。
埋め込みモデルを変更する場合は、別の `--db` を指定して再登録してください。

### 構成

```mermaid
flowchart TD
    subgraph ADD["資料の登録: rag.py ingest"]
        F["Markdown, テキスト, PDF, JSON, SystemVerilog, Verilog"] --> S["documents.py: 出典付きの断片に分割"]
        S --> E1["埋め込みモデル（任意）"]
    end
    S --> DB[("ローカルの LanceDB フォルダー")]
    E1 -->|"ベクトル"| DB
    subgraph FIND["検索: search"]
        Q["質問"] --> KW["キーワード検索 上位 10 件"]
        Q --> VS["意味検索 上位 10 件（任意）"]
        KW --> FU["順位を統合し上位 5 件を選択"]
        VS --> FU
    end
    DB --> KW
    DB --> VS
    FU --> T["rag.py search: 端末に断片を表示"]
    FU --> A["rag.py ask: チャットモデルが出典付きで回答"]
    FU --> X["rag_server.py: 他のアプリ向け MCP ツール"]
```

- キーワード検索にモデルは不要です。「任意」の 2 つは `--embed` を付けて登録した場合だけ使います。
- 資料、断片、ベクトルはデータベースのフォルダーに保存されます。リモートのサーバーを選んだ場合だけ、本文が外部に送信されます。
