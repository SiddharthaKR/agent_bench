# Plan: use AMD Ross inside Agent Bench workflows

## Context
The user wants AMD Ross (AMD's AI helper for Vivado and Vitis) inside their Agent Bench workflows. Setup:
- **Mac:** runs only the AI models, in LM Studio.
- **Linux server:** runs Agent Bench, Vivado, and Ross.

Ross has three parts:
- **How-to guides (SKILL.md files):** Agent Bench can already import these.
- **Vivado connection:** a stdio MCP server, which Agent Bench can already use.
- **Offline AMD document search:** an MCP server over **HTTP**, which Agent Bench **cannot** use yet. Its MCP client is stdio-only, and HTTP/SSE entries are rejected as "not supported yet" in `parseMcpJson`.

The goal is that the fpga agent, and every workflow step that uses it, can read Ross guides, drive Vivado, and search AMD docs offline. Ross is kept only if it makes more practice tasks pass.

## Step 1: Add MCP over HTTP to Agent Bench (the only real code)
- **`src/mcp.ts`:**
  - Add an optional `url?: string` to `McpServer`. A server has either `command` or `url`.
  - Add one helper, `makeTransport(server, cwd)`, used by both `connectMcp` and `testMcpConnection`:
    - with `url`, it returns `StreamableHTTPClientTransport` (`@modelcontextprotocol/sdk/client/streamableHttp.js`, SDK 1.32.2);
    - otherwise it returns the current `StdioClientTransport`.
  - `parseMcpJson`: accept `url` / `type: "http"` entries instead of rejecting them. Keep `type: "sse"` rejected, since the old transport is not needed.
  - Rule: only `http://` or `https://`.
  - Rule: headers come from `env` values named in `envKeys`. That allows a bearer key without putting it in `agent.json`.
- **`src/config.ts`:** add `url` to `McpLibraryServer`. Carry it through:
  - `mergeMcpServers`
  - `sanitizeMcpLibrary`
  - `saveMcpLibraryServer` (needs command **or** url)
  - `resolveAgentMcpEntries`
- **`src/shared/agents.ts`:** add `url?` to `McpServerInfo` and `McpLibraryInfo`.
- **`src/agent-store.ts`:**
  - validation at about line 175 accepts a `url` in place of `command`;
  - the saved entry includes `url`.
- **`src/server/http.ts`:** the `/mcp/test` route (about line 446) passes `url` and makes `command` optional when `url` is given.
- **`web/src/agents/AgentsScreen.tsx`:**
  - the New MCP server form gets a **Command / Web address (URL)** choice;
  - the lists show the URL where they now show the command (via `formatMcpArguments`).
- **`docs/HOWTO.md`:** add a line to "Add an MCP server" about web (HTTP) servers.

## Step 2: Ross on the Linux server (user steps, written as a short guide)
New section in `docs/HOWTO.md`, "Use AMD Ross". Download Ross (MIT licence) from GitHub. Then:
1. **Guides:** Agents → fpga → **Import skill** → `https://github.com/Xilinx/ross-ai-assistant`.
   - Pick `vivado-rtl-lint`, `vivado-simulate-rtl`, `vivado-timing-methodology-checks`, `vivado-ip-configurator`, `hls-optimize`, `hls-run-flow`.
   - This uses the existing `src/skill-import.ts`.
2. **Vivado connection:** Agents → fpga → New MCP server.
   - Command: the Ross Vivado server with `--stdio-bridge`.
   - **Test**, then switch on only `vivado_execute`, `vivado_status`, `vivado_log_messages`. Agent Bench uses at most 12 tools per server, and fewer keeps small models on track.
3. **Offline document search:**
   - Start the Ross local knowledge base in Docker (needs the AMD package from the user's AMD account, about 4 GB).
   - Add it as a web MCP server at `http://127.0.0.1:8080/mcp/doc-search`.
   - Use only the local search, never AMD's cloud search, so questions about the private board stay inside the lab.
4. **Workflow:** add an agent step after simulation, e.g. "Run the vivado-rtl-lint skill and fix what it finds", then simulate again.
   - Write the skill name in the task, because small models skip tools otherwise.

## Step 3: Fair test, with Ross vs without (on the server, Qwen 3.7 on the Mac)
- See `docs/HOWTO.md` ("Use AMD Ross in Agent Bench", step 7: **Fair test (2×2)**) and [docs/plan-ross-fair-test.md](plan-ross-fair-test.md) for the 2×2 OpenCode vs Agent Bench comparison using `examples/eval/scripts/ross_grid.sh`.
- Same 8 practice debug tasks (`examples/eval/tasks/rtl-debug/dev-*`), 2 runs each, with `examples/eval/scripts/project_tasks.ts`.
- Two setups:
  - fpga agent without Ross;
  - fpga agent with the Ross guides and doc search.
- Keep Ross only if more tasks pass, in line with the rule to keep only measured workflows.
- Write the numbers in `docs/rounds/`.
- These runs need the server, so the user runs them, or I run them when the server is reachable.

## Verification (what I can prove here, on the laptop)
- **Unit tests:**
  - `parseMcpJson` keeps `url` entries;
  - library merge, sanitize and save keep `url`;
  - agent-store accepts url-only entries.
  - Files: `test/mcp.test.ts`, `test/mcp-config.test.ts`.
- **Real HTTP test:** a small HTTP MCP server built with the SDK's `StreamableHTTPServerTransport`, which ships in the same SDK. Then:
  - `testMcpConnection` lists its tools;
  - a live Gemma session through `bench` calls its tool and answers with data only that tool has. This is the same check that already passed for stdio MCP.
- **Desktop app:** add the web MCP server in Agents, click **Test**, and see its tools.
- **Full test suite and type check**, then commit and push to master.
- **Not provable here:** the real Ross servers and Vivado. They need the Linux server and the AMD package, so that is the user's check after `git pull`.

## Not in this plan
- No home-made document index or vector database: Ross already provides one.
- No automatic error lookups yet. That is a separate small idea to measure later.
