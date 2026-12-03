# Glossary

Short definitions of the terms used in Agent Bench.

**agent**
: A configured assistant defined by a folder under `agents/<id>/` containing `agent.json` (name, allowed tools, skills, limits, subagents, MCP servers) and `prompt.md` (system prompt).

**agent tool**
: Any tool an agent can call via `@tool <name> ... @end`. This includes built-in `ToolSpec` tools (`src/tools/index.ts`), `project.json` commands listed in `agentTools`, and enabled MCP server tools.

**checkpoint**
: A per-turn snapshot under `runs/sessions/<id>/checkpoints/<turn>/` that saves the previous contents of files edited in that turn so you can restore files, chat, or both.

**cloud helper**
: An optional tool (`ask_cloud`, `src/cloud/`) that asks GitHub Copilot (Copilot CLI) or the Gemini API a question. Names, addresses, hosts, paths and part numbers are replaced by placeholders first, you approve the text, and every message is logged in `.agentbench/cloud-log.jsonl`. Off by default.

**compaction**
: Summarizing older conversation turns with one model call (`compactContext` in `src/context.ts`) when the prompt approaches the context budget. The summary replaces older turns in the prompt while the full history stays in the trace.

**context budget**
: The token limit for a model server (`contextTokens` in `config.json` or `config.local.json`, defaulting to `DEFAULT_CONTEXT_TOKENS` = 32768). Estimated at 3 characters per token (`CHARS_PER_TOKEN`).

**dev vs held-out**
: Benchmark split policy. **Dev** (for example the 39-problem VerilogEval dev set) is used to tune skills, prompts, and workflows. **Held-out** (for example the 117-problem VerilogEval held-out set) is never tuned on and is only measured for an honest score.

**error library**
: Known errors with probable cause and fix, one JSON file per entry in `library/errors/`. Confirmed entries add up to two short hints under a failed check. Candidates are collected from runs and confirmed when the fix passes again.

**escalation**
: An optional run behaviour (off by default). After 2 failed checks in one run, the run moves to the next reachable server in the agent's or step's `escalate` list and stays there.

**example**
: A self-contained folder under `examples/` (such as `examples/eval/`, `examples/pyrpl/`, or the private target RFSoC example). Examples are optional add-ons; deleting any folder under `examples/` never breaks the core app.

**host**
: A machine named under `hosts` in `config.local.json`, reached with an ssh alias from `~/.ssh/config` (or the local machine when `ssh` is omitted). The `host_*` and `net_*` tools run commands on it. Measurement commands run at once, others ask first, and reboot, shutdown and PCI reset writes are always refused.

**harness**
: The software loop around the language model: system prompt, text tool protocol, tools, loop guard, context trimming, checks, and retry workflows.

**Lab tools**
: A checkbox in the top bar that shows the **Evals** screen from the optional `examples/eval/` plug-in.

**MCP server**
: A Model Context Protocol stdio server (`src/mcp.ts`) configured per agent (`agent.json` `mcp` array) to provide external tools, with secrets stored in `config.local.json`.

**model server**
: An OpenAI-compatible HTTP endpoint (such as LM Studio or Ollama) defined under `servers` in `config.json` or `config.local.json` with `baseUrl`, `model`, and optional limits (`seconds`, `maxTokens`, `contextTokens`, `extra`).

**results card**
: A collapsed card in the chat and on a workflow step for the network measurement tools (`net_*`) and CSV plots. It shows charts, counters and verdicts; **Save run** writes it to `net-results/` in the project, and two saved runs can be compared.

**onFail**
: A workflow step rule (`{ "goTo": "<step-id>", "maxRounds": N }`) that jumps back to an earlier step (or to the next repair agent step for `problem-check`) when a step fails.

**plan mode**
: A read-only session mode (`mode: "plan"`) where write tools are withheld so the agent explores and writes a plan before you switch to act mode to make changes.

**project command**
: A shell command defined in `<project>/project.json` under `commands` (for example build, sim, lint, or synth). It appears as a button in the UI and, if listed in `agentTools`, as a zero-argument tool for the agent.

**raw vs harness vs cheap-first**
: Evaluation modes. **Raw** sends the prompt to the model once with no tools or retries. **Harness** runs the full agent loop with tools and checks. **Cheap-first** (`examples/eval/workflows/cheap-first.json`) gets one raw answer, checks it, and runs the repair agent only if the check fails.

**speculative decoding**
: A small draft model that speeds up a big model on LM Studio. It is used only when the server names a `draftModel` and a one-time check shows it is compatible. Off by default.

**session**
: One persistent chat conversation on the Work screen (`src/session.ts`), stored under `runs/sessions/<id>/` with its message history, checkpoints, and optional git branch.

**skill**
: A Markdown file (`agents/<id>/skills/<name>.md` or imported `SKILL.md`) with short domain rules loaded on demand via `use_skill` so the base prompt stays small.

**starter**
: A project template (`src/starters/index.ts`) that detects an existing FPGA/HLS/Git repo or scaffolds a new one (`project.json`, Tcl scripts, `AGENTS.md`, `.gitignore`, and starter sources).

**step (agent / command / special)**
: One unit in a workflow (`workflows/*.json`). An **agent** step runs an agent on a task; a **command** step runs a shell command array; a **special** step (`judge`, `raw`) is handled by an optional plug-in hook (`WorkflowDeps.runSpecial`).

**subagent**
: A child agent listed in an agent's `subagents` array and called via `ask_agent` (`src/subagent.ts`). It runs in a fresh context and returns a short summary.

**trace**
: A timestamped folder (`runs/<YYYYMMDD-HHMMSS>-<label>/`) containing `trace.jsonl` (every model call, tool call, and event) and `summary.json`, viewable on the Trace screen.

**YOLO**
: A per-session switch that approves edits, commands and tool permission requests without asking. Agent questions still wait for you. Off for new sessions.

**Try on both**
: Running the same task on two model servers in parallel (`src/try-both.ts`), each in its own git worktree or filtered source copy, then comparing both diffs and keeping one or discarding both. The button by Send shows only when **Settings → Try on both** is on (off by default).

**turn**
: One user message plus all model calls, tool calls, file edits, and checks that happen until the agent finishes or stops.

**walkthrough**
: A deterministic end-of-turn summary (`src/walkthrough.ts`) built from turn events without calling a model, listing changed files and check results.

**workflow**
: A JSON pipeline in `workflows/*.json` (`src/workflow.ts`) that chains `agent`, `command`, and `special` steps with `{placeholder}` substitution, `onFail` loops, and `parallel` groups.
