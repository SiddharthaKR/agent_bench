# Research connectors and agents

Local models can delegate web and office-knowledge research to dedicated sub-agents (`web-research` and `office-research`). Each sub-agent runs in its own fresh context and returns only a short summary with sources, keeping the main agent's context small.

Everything is **off by default**:
- Every connector in `connectors` defaults to `"enabled": false`.
- Disabled connectors do not register their tools, so they cost zero prompt tokens.
- Both research sub-agents are switched off by default on `general` and `fpga` (you can turn them on from the Agents screen or in `agent.json`).

## Connectors (`config.local.json`)

Put your machine-specific connector settings and URLs in `config.local.json` (never commit secrets; use `"$ENV:VAR_NAME"` in `headers` to read from environment variables).

### `searxng`
Searches a local or internal SearXNG instance via `GET <url>/search?q=<query>&format=json` (direct connection, 10 s timeout, HTTP/HTTPS only).

- `enabled`: `boolean` (default `false`)
- `url`: `string` — base URL of your SearXNG instance

### `webFetch`
Fetches a single HTTP(S) page, strips scripts/styles/HTML tags, collapses whitespace, and caps the output. Refuses non-HTTP(S) URLs and private/loopback addresses unless `allowLocal: true`.

- `enabled`: `boolean` (default `false`)
- `maxChars`: `number` (optional, default `4000`)
- `allowLocal`: `boolean` (optional, default `false`)

### `knowledge`
A list of HTTP search/RAG endpoints. Supports both **n8n graph-RAG webhooks** (which often return a synthesized answer via `answerPath`) and **enterprise RAG** APIs with custom field names.

Each entry has:
- `name`: `string` — unique source name (shown in `knowledge_search` help and usable via `source: <name>`)
- `enabled`: `boolean` (default `false`)
- `kind`: `"search"`
- `url`: `string` — endpoint URL
- `method`: `"POST" | "GET"` (optional, default `"POST"`)
- `headers`: `Record<string, string>` (optional; values starting with `"$ENV:"` read `process.env`)
- `queryField`: `string` (optional, default `"query"`)
- `topKField`: `string` (optional, default `"top_k"`)
- `resultsPath`: `string` (optional, default `"results"`; dot-separated path into JSON response)
- `textField`: `string` (optional, default `"text"`)
- `sourceField`: `string` (optional, default `"source"`)
- `answerPath`: `string` (optional; dot-separated path to a direct answer string, e.g. for n8n)

### `learnHarness`
Connects to a running Learning Harness instance using `GET <url>/api/knowledge/map` (document outline) and `GET <url>/api/knowledge/section?scope=&doc=&path=`.

- `enabled`: `boolean` (default `false`)
- `url`: `string` — base URL of the Learning Harness server
- `headers`: `Record<string, string>` (optional, e.g. `Cookie` or `Authorization` using `"$ENV:NAME"`)

### Example `config.local.json`

```json
{
	"connectors": {
		"searxng": {
			"enabled": true,
			"url": "http://127.0.0.1:8080"
		},
		"webFetch": {
			"enabled": true,
			"maxChars": 4000,
			"allowLocal": false
		},
		"knowledge": [
			{
				"name": "n8n-graph-rag",
				"enabled": true,
				"kind": "search",
				"url": "https://n8n.example.internal/webhook/graph-rag",
				"method": "POST",
				"headers": {
					"Authorization": "$ENV:N8N_RAG_TOKEN"
				},
				"queryField": "query",
				"answerPath": "answer",
				"resultsPath": "sources",
				"textField": "snippet",
				"sourceField": "title"
			},
			{
				"name": "enterprise-rag",
				"enabled": false,
				"kind": "search",
				"url": "https://rag.example.internal/v1/search",
				"method": "POST",
				"headers": {
					"X-API-Key": "$ENV:ENTERPRISE_RAG_KEY"
				},
				"queryField": "q",
				"topKField": "limit",
				"resultsPath": "hits",
				"textField": "content",
				"sourceField": "document"
			}
		],
		"learnHarness": {
			"enabled": true,
			"url": "http://127.0.0.1:3000",
			"headers": {
				"Cookie": "$ENV:LEARNHARNESS_COOKIE"
			}
		}
	}
}
```

## Tools

All research tool outputs are capped at 5 hits, ~500 characters per hit, with source/URL included:
- `web_search(query)` — enabled when `connectors.searxng.enabled` is `true` and `url` is set.
- `web_fetch(url)` — enabled when `connectors.webFetch.enabled` is `true`.
- `knowledge_search(query, source?)` — enabled when at least one `knowledge` entry or `learnHarness` is enabled. Lists enabled source names in its argument help.

## Research sub-agents

- `agents/web-research` ("Web research"): uses `web_search` and `web_fetch`. Returns at most ~12 lines with numbered source URLs.
- `agents/office-research` ("Office knowledge research"): uses `knowledge_search` and `read_file`. Quotes the source of each fact and reports clearly if nothing was found.

To let `general` or `fpga` call them via `ask_agent`, enable `web-research` and/or `office-research` in the Agents screen (or add them to `"subagents"` in `agent.json`).
