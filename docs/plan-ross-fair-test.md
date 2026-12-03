# Plan: a fair 2×2 test of AMD Ross (OpenCode and Agent Bench, with and without Ross)

## Context
The user wants to know whether AMD Ross really helps. Comparing "Agent Bench + Ross" against "OpenCode alone" changes two things at once, so it is not a fair test. The fair test changes one thing at a time:

| | without Ross | with Ross |
|---|---|---|
| OpenCode | A | B |
| Agent Bench (fpga agent / debug workflow) | C | D |

All four cells use the same model, tasks, time limit, isolated workspace, private checker and repeats.

**What exists today** (`examples/eval/scripts/project_tasks.ts`, modes `raw | harness | cheap | opencode`):
- **Cell C** works.
- **Cell A** works only from the command line, and only with **Ollama**: `examples/eval/src/opencode.ts` writes an `opencode.json` with an ollama provider and nothing else.
- **Missing:**
  - OpenCode with **LM Studio** (the Mac);
  - OpenCode **with Ross** (MCP servers plus guides);
  - Agent Bench with a **chosen agent** (e.g. `fpga-ross`) instead of the hard-coded `fpga`;
  - OpenCode mode and a Ross switch in the **Evals screen**;
  - one command that runs **all 4 cells**.

**Existing pieces this builds on:**
- MCP over web address (commit `9c6a9d4`).
- The MCP library in `config.local.json` (`loadMcpLibrary`, `src/config.ts`).
- `runOpenCodeTask`'s injectable `runCommand`, used for tests.
- `debugWorkflowForTask` (`examples/eval/src/debug-workflow.ts`), whose agent steps use `agent: "fpga"`.
- The Project-tasks job route, `examples/eval/src/dashboard-routes.ts:52`.

## One Ross setup, shared by both harnesses (fairness)
Ross is described once and both harnesses read the same description.
- **MCP library** (`config.local.json` → `mcpServers`, which the Agents screen already edits). Two entries with fixed names:
  - `ross_vivado`: local command with `--stdio-bridge`, `tools` limited to `vivado_execute`, `vivado_status`, `vivado_log_messages`;
  - `ross_docs`: `url` `http://127.0.0.1:8080/mcp/doc-search`.
- **Guides:** a new optional `"ross": { "skillsDir": "<path to the cloned Ross repo's skills>" }` in `config.local.json`. Only the guide folders named in `"ross.skills"` are used (default list: vivado-rtl-lint, vivado-simulate-rtl, vivado-timing-methodology-checks, vivado-ip-configurator, hls-optimize, hls-run-flow).
- Missing pieces are reported once at the start of a run ("ross_docs not configured") and the run stops. It never silently runs "with Ross" without Ross.

## Changes (each its own commit: what, why, decision, how checked)

1. **OpenCode with LM Studio and with Ross:** `examples/eval/src/opencode.ts`.
   - `runOpenCodeTask` gets `ross?: { mcp: McpServer[]; skills: { name: string; dir: string }[] }`. The `opencode.json` it writes into the task workspace then holds:
     - the provider (ollama as today, **or** an OpenAI-compatible LM Studio provider at the server's `baseUrl` with the model id);
     - an `mcp` section: a local command becomes `{type: "local", command: [cmd, ...args]}`, a web address becomes `{type: "remote", url, headers}`;
     - the guides: the chosen SKILL.md folders copied to OpenCode's skills folder in the workspace, if OpenCode 2.1.4 reads one; otherwise their text added to the workspace `AGENTS.md`.
   - agy must confirm the exact config keys and the skills folder against installed `opencode v2.1.4` (its `--help` and the config schema) and say which it used. Nothing guessed.
   - LM Studio is detected the same way as elsewhere (`isLmStudioServer` in `src/speculative.ts`). The OpenCode model id comes from the server's model unless `--opencodeModel` is given.
2. **Agent choice for Agent Bench:** `examples/eval/scripts/project_tasks.ts`.
   - New `--agent <id>` (default `fpga`) used for plain agent runs and for every `agent: "fpga"` step of the debug workflow (`debugWorkflowForTask`).
   - New `--ross` flag:
     - mode `opencode`: pass the shared Ross setup to `runOpenCodeTask`;
     - mode `harness`: run with a temporary copy of the chosen agent that has the Ross MCP entries and guides added. The copy goes into the run folder, so the user's agents are never changed.
   - The results row's `setup` names the cell (`opencode`, `opencode+ross`, `harness`, `harness+ross`), so the Results tab keeps them apart.
3. **One command for the whole grid:** `examples/eval/scripts/ross_grid.sh`.
   - Usage: `bash examples/eval/scripts/ross_grid.sh -s mac-qwen [-m <model>] [-t 600] [-r 2] [--task …]`.
   - Runs cells A, B, C, D one after another (one model server, one job at a time) with identical options.
   - Prints a 4-line pass table plus the per-task differences A↔B and C↔D.
4. **Evals screen:** `examples/eval/web/EvalsScreen.tsx`, `examples/eval/src/dashboard-routes.ts`, `dashboard-types.ts`, `dashboard-api.ts`.
   - Project tasks get the mode **OpenCode** next to Raw / Harness / Cheap, plus a **Use AMD Ross** checkbox (shown only when the Ross setup is complete).
   - The route passes `--mode opencode` and `--ross`.
5. **Docs:** `docs/HOWTO.md` "Use AMD Ross" gets a step 8, "Fair test (2×2)", with the grid command and the config entries. `docs/plan-amd-ross.md` Step 3 points to it.

## How the work is done
- **agy implements** from a brief per change, in order 1 → 4 plus docs. agy does not commit.
- **The main session:**
  - reviews each diff;
  - runs the tests, both type checks and a live check;
  - commits each change separately, with what / why / decisions / how checked;
  - pushes to master at the end.
- Privacy: never write the private board's model name; say "private target RFSoC board".

## Verification (on this laptop; real Ross needs the Linux server)
- **Unit tests:**
  - the `opencode.json` written for ollama, for LM Studio, and with Ross MCP entries (local and web) and guides;
  - `--agent` and `--ross` parsing, and a missing Ross setup failing clearly;
  - the agent copy gets the Ross entries and the original is untouched;
  - the dashboard route accepts OpenCode and Ross, and rejects bad input;
  - the grid script's argument handling.
- **Live, with stand-ins for Ross:**
  - a stand-in "Ross" made of the stdio test MCP server plus the HTTP test MCP server (`test/fixtures/mcp-http-server.mjs`), and a stand-in guide;
  - run the grid with `-n 1` on one rtl-debug practice task with local Ollama Gemma, through installed OpenCode 2.1.4 and through Agent Bench;
  - check all 4 cells run, get judged, and land as 4 separate setups in Results;
  - check the trace or OpenCode output shows the stand-in tools listed in the "+ross" cells only.
- **Desktop app:** in Evals → Project tasks, the OpenCode mode and the Use AMD Ross checkbox are visible and start a job.
- **Full suite and both type checks** before each commit.
- **Not provable here:** the real Ross servers and Vivado, and LM Studio on the Mac. The user runs the grid on the server: `bash examples/eval/scripts/ross_grid.sh -s mac-qwen -t 600 -r 2`.
