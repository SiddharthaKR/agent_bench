# Research agents and connectors (approved design — build exactly this)

You work alone in your own git worktree and branch; nobody can answer questions. If a detail is open, choose the simplest option and list it in your notes under "Decisions to confirm".

Rules: TDD (test first, see it fail, then code). Never install or download packages (Node's built-in `fetch` only). No git push. Do not touch `config.local.json` (the real one), `runs/`, `workflows/workflow-1.json`. Code easy for newcomers. One commit per part: title `feat(area): ...`, body Why / What / Checked; no Co-Authored-By or "Generated with" lines. Notes in `docs/rounds/2026-11-29-research.md`, committed last. Another builder is changing `src/session.ts`, `src/server/http.ts`, `web/src/settings.tsx`, `web/src/work/*` right now: touch those only where you must, keep such changes small.

Goal: a local model can ask for research **without filling its own context**. Everything is **off by default**.

## 1. Connectors (`config.json` shape, values set by the user in `config.local.json`)

Add an optional `connectors` block to the config (`src/config.ts`, merged like `servers`), every entry with `"enabled": false` unless the user turns it on. Document all of it in `docs/research.md` with a filled-in example.

- `searxng`: `{ enabled, url }`. Method copied from the learning harness (`C:\Users\siddh\Documents\Personal\Hackathon\learnharness-office\src\server\search.ts`, read it): `GET <url>/search?q=<query>&format=json`, called directly (no proxy), 10 s timeout, only http(s) URLs, take `results[].title/url/content`.
- `webFetch`: `{ enabled, maxChars? }`: fetch one http(s) page, return readable text only (strip scripts/styles/tags, collapse spaces), capped (default 4000 chars), 15 s timeout, refuse non-http(s) and private/loopback addresses unless `allowLocal: true`.
- `knowledge`: a list of HTTP knowledge sources, each `{ name, enabled, kind: "search", url, method?: "POST"|"GET", headers?: {..}, queryField?: "query", topKField?: "top_k", resultsPath?: "results", textField?: "text", sourceField?: "source", answerPath?: string }`. This one shape covers an **n8n graph-RAG webhook** (often returns an answer: use `answerPath`) and the **enterprise RAG** whose API contract comes later (fill the field names then). Header values may reference env vars as `"$ENV:NAME"` so keys stay out of files.
- `learnHarness`: `{ enabled, url, headers? }` for the learning harness knowledge (read `app/api/knowledge/map/route.ts` and `app/api/knowledge/section/route.ts` in that folder): `GET <url>/api/knowledge/map` (document outline) and `GET <url>/api/knowledge/section?scope=&doc=&path=` (section text). Auth is the user's session; allow a `Cookie`/`Authorization` header from config.

## 2. Tools (built-in `ToolSpec`s, in `src/tools/research/` or similar)

Each tool exists for an agent **only when its connector is enabled** (otherwise it is not offered at all, so it costs no prompt space). Outputs are capped: at most 5 hits, ~500 characters each, always with source/URL.

- `web_search(query)` → numbered hits: title, URL, snippet.
- `web_fetch(url)` → page text (capped).
- `knowledge_search(query, source?)` → hits (text + source) from enabled `knowledge` sources and the learning harness (search the map titles, then read the best sections); `source` picks one by name; the tool help lists the enabled source names.

Errors are short and plain ("SearXNG did not answer in 10 s").

## 3. Two research agents (separate contexts)

- `agents/web-research`: "Web research". Tools: `web_search`, `web_fetch`. Prompt: answer the question from the web, check two sources when possible, reply with a short answer (at most ~12 lines) and a numbered list of source URLs; never paste whole pages.
- `agents/office-research`: "Office knowledge research". Tools: `knowledge_search`, `read_file`. Prompt: answer from the office knowledge (enterprise RAG, n8n graph RAG, learning harness), quote the source of each fact, say clearly when nothing was found; short answer with sources.

They run as sub-agents through the existing `ask_agent` mechanism (read `src/subagent.ts`), so the calling agent only gets the short summary back. Add both to the `subagents` list of `agents/general` and `agents/fpga` **switched off** (the Agents screen already lets the user turn a sub-agent on; check how "enabled" works for sub-agents and keep them off by default). If an agent's research connector is not enabled, its research sub-agent says so in one line instead of failing.

## 4. Checks

Tests with **fake** HTTP servers (Node `http` on port 0) or an injected fetch, never real services: config merge and defaults (all off); tools absent when off and present when on; SearXNG request shape and parsing (incl. non-200 and timeout); web_fetch strips HTML, caps, refuses `file:`/`javascript:`/private addresses by default; knowledge connector with `resultsPath/textField/sourceField`, with `answerPath` (n8n), with `$ENV:` headers; learn-harness map + section; both agents' files valid and their sub-agent entries off. Then `npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, and `timeout 900 npx.cmd vitest run --testTimeout=60000 --hookTimeout=60000` with `C:/iverilog/bin` on PATH. Note in the round notes what could not be checked (no SearXNG/n8n/RAG running here).
