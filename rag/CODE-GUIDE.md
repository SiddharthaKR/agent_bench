# Reading the RAG code

Start with one question. **When does Riverside stay open late?** The answer lives in
[notes.json](examples/notes.json). Your first goal is to see that passage in the search
results. Once retrieval works, you can decide which model should write the answer.

## 1. Follow a document

After [setup](README.md#setup-python-312), open a terminal in this folder.

```sh
python rag.py --db demo.lance ingest examples
python rag.py --db demo.lance search --json "Riverside"
```

The example collection has eight passages. Look for the label
`notes.json > Riverside Makerspace hours` and the words **first Wednesday**.
You just exercised the entire keyword search path without a model.

```text
examples/notes.json
  └─ rag.py         main → run → ingest → find_files
       └─ documents.py     load → _json → _emit → chunks
            └─ rag.py      terms + optional embed → LanceDB

question
  ├─ rag.py         search → matching passages → terminal or JSON
  ├─ rag.py         ask → search → numbered passages → chat model → answer
  └─ rag_server.py  rag_search → search → passages → your app's model
```

## 2. Read the three Python files

### [documents.py](documents.py) turns files into passages

Start at `load()` at the bottom. `READERS` picks a reader by extension.
Each reader yields pairs such as the following shortened example.

```python
("notes.json > Riverside Makerspace hours", "Fictional example. The Riverside Makerspace ...")
```

- `_text` tracks Markdown headings and line numbers. `_pdf` extracts one page at a time.
- `_code` reads SystemVerilog and Verilog. It groups whole lines up to 1,200 characters and
  labels each piece with its line range, such as `sync_fifo.sv:1-30`.
- `_json` accepts exported records or a repository index with excerpts and principles.
- `_emit` adds part numbers to long sections. `chunks` uses 1,200 characters per
  piece with 100 characters of overlap so a sentence crossing a boundary is easier to find.

To see exactly what the indexer receives, run this in Python from the project folder.

```python
from documents import load
for label, text in load("examples/notes.json"):
    print(label, text[:60])
```

### [rag.py](rag.py) stores and retrieves the passages

`main` reads command-line options. `run` selects an action. Follow `ingest` and
`search` first. HTTP and model selection can wait.

| LanceDB table | Field | Purpose |
| --- | --- | --- |
| chunks | source | Absolute path used to replace previous passages from the same file |
| chunks | label | Human-readable citation such as a heading or PDF page |
| chunks | text | Original passage supplied to the reader or model |
| chunks | terms | Searchable label and text with additional Japanese character pairs |
| chunks | vector | Optional numeric representation from the embedding model |
| meta | embed_model | Model ID to reuse for questions, empty for keyword search |

`open_db` opens these tables. `ingest` keeps the rows for other files, replaces
rows from successfully read files and rebuilds the full-text index. This reads
the existing collection into memory, so use small collections and one writer at
a time. Deleting a source file does not delete its old rows. A fresh database
is the simplest way to remove stale documents.

`search` asks LanceDB to rank keyword matches using BM25. A rare relevant word
like “Riverside” generally matters more than a common word like “the”.
If the database contains vectors, `embed` also converts the question into a vector
and LanceDB finds nearby passages. `fuse` combines both top-ten lists.

**Why two rankings?** A passage at rank 2 in both lists scores
`1/62 + 1/62`. A passage at rank 1 in only one list scores `1/61`.
The first passage wins because both searches found it. These numbers measure
agreement between rankings, not factual confidence. Even an unrelated vector
query can return neighbors. Review the first three passages before trusting an answer.

### [rag_server.py](rag_server.py) makes search callable from other apps

`check_db` validates an existing collection. `build` registers one MCP tool,
`rag_search`. The host chooses the database and embedding server at startup.
The tool accepts only a question and returns labels and passages. It omits the
stored source path and vectors. The text itself may still contain private data.

The [TypeScript](clients/search.mts) and [C#](clients/Program.cs) examples start
Python, connect over stdio, call the same tool, print the response and close the
connection. A full app can keep the connection open across questions. Keep logs
on stderr because stdout carries the MCP protocol. See [MCP setup](MCP.md).

## 3. See which model gets which data

| Action | Embedding server | Chat server |
| --- | --- | --- |
| Keyword import or search | No request | No request |
| Hybrid import | Document chunks | No request |
| Hybrid search, including MCP | Question | No request |
| Terminal ask | Question if hybrid | Question and numbered passages when hits exist |

`server_url` maps a server name to an endpoint. Port 1234 is used unless the entry
names a port, as `ollama` does with 11434. `pick` resolves CLI flags and
environment defaults. `list_models` reads available IDs. `embed` requests vectors.
`ask` builds the final prompt and prints the model's answer alongside the sources.
The system prompt asks for citations. It cannot guarantee that a citation supports a claim.
The database stores the embedding ID only. Use the same embedding weights for
import and search. You can change the chat model without rebuilding the collection.

## 4. Make one change at a time

| Goal | Edit | Check |
| --- | --- | --- |
| Add CSV or another export | In documents.py, yield label and text pairs, register the extension in READERS and add it to SUPPORTED in rag.py | Load a two-row fixture and search a unique word from each row |
| Change passage size | CHUNK_SIZE and OVERLAP in documents.py | Keep overlap smaller than size and rebuild in a fresh folder |
| Get more passages | TOP_K in rag.py | Check context length and update the MCP description and tests |
| Improve relevance | terms or fuse in rag.py | Compare results before and after on your own questions. Use new questions before trusting a fusion change |
| Change answer style | SYSTEM in rag.py | Inspect the source passages separately from the generated answer |

Run `python -m unittest discover`. [Loader tests](test_documents.py) cover extraction,
[retrieval tests](test_rag.py) exercise LanceDB with simulated model responses,
and [MCP tests](test_server.py) launch a real stdio server when the MCP SDK is installed.

## 日本語での読み方

最初に `python rag.py --db demo.lance ingest examples` を実行し、
`python rag.py --db demo.lance search "さくら工房の開館時間"` で出典と本文を確認します。
資料の分割は `documents.py` の `load`、登録と検索は `rag.py` の `ingest` と
`search`、他のアプリからの呼び出しは `rag_server.py` の `rag_search` を順に追います。
SystemVerilog は `documents.py` の `_code` が行範囲付きで分割します。
検索の比較方法と実測値は [BENCHMARK.md](BENCHMARK.md) を参照してください。
検索結果が正しいのに回答が違う場合は、`ask` がチャットモデルに渡す資料と質問を確認してください。
