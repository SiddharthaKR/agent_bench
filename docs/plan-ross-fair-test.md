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
  - Agent Bench running a **chosen workflow** (`--workflow`) instead of only the built-in debug workflow;
  - OpenCode mode, a Ross switch (for OpenCode), and a Workflow dropdown (for Harness) in the **Evals screen**;
  - one command that runs **all 4 cells**.

**Existing pieces this builds on:**
- MCP over web address (commit `9c6a9d4`).
- The MCP library in `config.local.json` (`loadMcpLibrary`, `src/config.ts`).
- `runOpenCodeTask`'s injectable `runCommand`, used for tests.
- `debugWorkflowForTask` (`examples/eval/src/debug-workflow.ts`), whose agent steps use `agent: "fpga"`.
- The Project-tasks job route, `examples/eval/src/dashboard-routes.ts:52`.

## Simplified design

Simplified 2026-12-03 at the user's request: the workflow → step → agent hierarchy already chooses Ross.

Agent Bench gets Ross through the user's own agent (e.g. `fpga-ross` with Ross MCP servers and guides attached on the **Agents** screen) and a copy of their workflow whose steps use that agent. The eval runner does **not** modify or synthesize Agent Bench agents:
- **Agent Bench (`--mode harness`):** the runner only picks the workflow (`--workflow <id or path>`), and each step uses its own `step.agent`.
- **OpenCode (`--mode opencode`):** OpenCode has no Agent Bench agents, so `--ross` is **OpenCode only**. Both harnesses still share the same `config.local.json` MCP library entries (`ross_vivado`, `ross_docs`), and OpenCode reads `"ross": { "skillsDir", "skills" }` from `config.local.json`.
- Missing pieces in `config.local.json` or missing workflow/agent folders are reported once before any task runs.

## Changes (each its own commit: what, why, decision, how checked)

1. **OpenCode with LM Studio and with Ross:** `examples/eval/src/opencode.ts`.
   - `runOpenCodeTask` gets `ross?: { mcp: McpServer[]; skills: { name: string; dir: string }[] }`. The `opencode.json` it writes into the task workspace then holds:
     - the provider (ollama as today, **or** an OpenAI-compatible LM Studio provider at the server's `baseUrl` with the model id);
     - an `mcp` section: a local command becomes `{type: "local", command: [cmd, ...args]}`, a web address becomes `{type: "remote", url, headers}`;
     - the guides: the chosen SKILL.md folders copied to OpenCode's skills folder in the workspace, if OpenCode 2.1.4 reads one; otherwise their text added to the workspace `AGENTS.md`.
   - agy must confirm the exact config keys and the skills folder against installed `opencode v2.1.4` (its `--help` and the config schema) and say which it used. Nothing guessed.
   - LM Studio is detected the same way as elsewhere (`isLmStudioServer` in `src/speculative.ts`). The OpenCode model id comes from the server's model unless `--opencodeModel` is given.
2. **Workflow choice for Agent Bench (`--workflow`); `--ross` is OpenCode only:** `examples/eval/scripts/project_tasks.ts`.
   - `--ross` works only with `--mode opencode` (refused for any other mode).
   - New `--workflow <id or path to .json>` for `--mode harness` (refused for other modes): looks up the workflow in `<data dir>/workflows`, `<root>/workflows`, `<root>/examples/eval/workflows`, and built-in starters, validates it with `validateWorkflow`, and checks that every enabled agent step's folder exists under `<data dir>/agents/` or `<root>/agents/`. Without `--workflow`, keeps the built-in debug workflow for `rtl-debug`/`pyrpl` and plain `--agent` otherwise.
   - The results row adds `workflow` (`built-in` or the workflow id) and `agents` (the distinct agent ids used), with `workflow` appended as the last TSV column; `setup` is `opencode`, `opencode+ross`, `harness`, `raw`, or `cheap`.
3. **One command for the whole grid:** `examples/eval/scripts/ross_grid.sh` and `examples/eval/scripts/ross_grid_report.ts`.
   - Usage: `bash examples/eval/scripts/ross_grid.sh -s mac-qwen [-m <model>] [-t 600] [-r 2] [--task …] --workflow <id> --workflow-ross <id>`.
   - Checks `loadRossSetup` and both workflows before running, then runs cells A (`opencode`), B (`opencode --ross`), C (`harness --workflow`), and D (`harness --workflow-ross`) one after another with identical options.
   - Prints a table (`cell`, `setup`, `workflow`, `agents`, `passed/total`), task differences B vs A and D vs C, and one warning line if workflows C and D differ in anything besides their agents.
4. **Evals screen:** `examples/eval/web/EvalsScreen.tsx`, `examples/eval/src/dashboard-routes.ts`, `dashboard-types.ts`, `dashboard-api.ts`, `dashboard-catalog.ts`.
   - Project tasks get the mode **opencode** next to raw / harness / cheap. Mode **harness** shows a **Workflow** dropdown (Built-in plus `/api/workflows`) and a hint to pick a workflow whose agent has Ross attached; mode **opencode** shows a **Use AMD Ross** checkbox when Ross is ready (or the setup issue when not).
   - Built-in `rtl-debug`, `timing`, and `hls` tasks run without PyRPL or private target RFSoC source folders.
5. **Docs:** `docs/HOWTO.md` "Use AMD Ross in Agent Bench" step 7 ("Fair test (2×2)") and `docs/plan-amd-ross.md` Step 3.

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
