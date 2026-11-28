# Glossary

Short definitions of the terms used in Agent Bench.

**agent**
: A configured assistant defined by a folder under `agents/<id>/` containing `agent.json` (name, allowed tools, skills, limits, subagents, MCP servers) and `prompt.md` (system prompt).

**agent tool**
: Any tool an agent can call via `@tool <name> ... @end`. This includes built-in `ToolSpec` tools (`src/tools/index.ts`), `project.json` commands listed in `agentTools`, and enabled MCP server tools.

**checkpoint**
: A per-turn snapshot under `runs/sessions/<id>/checkpoints/<turn>/` that saves the previous contents of files edited in that turn so you can restore files, chat, or both.

**compaction**
: Summarizing older conversation turns with one model call (`compactContext` in `src/context.ts`) when the prompt approaches the context budget. The summary replaces older turns in the prompt while the full history stays in the trace.

**context budget**
: The token limit for a model server (`contextTokens` in `config.json` or `config.local.json`, defaulting to `DEFAULT_CONTEXT_TOKENS` = 32768). Estimated at 3 characters per token (`CHARS_PER_TOKEN`).

**dev vs held-out**
: Benchmark split policy. **Dev** (for example the 39-problem VerilogEval dev set) is used to tune skills, prompts, and workflows. **Held-out** (for example the 117-problem VerilogEval held-out set) is never tuned on and is only measured for an honest score.

**example**
: A self-contained folder under `examples/` (such as `examples/eval/`, `examples/pyrpl/`, `examples/zcu208/`). Examples are optional add-ons; deleting any folder under `examples/` never breaks the core app.

**harness**
: The software loop around the language model: system prompt, text tool protocol, tools, loop guard, context trimming, checks, and retry workflows.

**MCP server**
: A Model Context Protocol stdio server (`src/mcp.ts`) configured per agent (`agent.json` `mcp` array) to provide external tools, with secrets stored in `config.local.json`.

**model server**
: An OpenAI-compatible HTTP endpoint (such as LM Studio or Ollama) defined under `servers` in `config.json` or `config.local.json` with `baseUrl`, `model`, and optional limits (`seconds`, `maxTokens`, `contextTokens`, `extra`).

**onFail**
: A workflow step rule (`{ "goTo": "<step-id>", "maxRounds": N }`) that jumps back to an earlier step (or to the next repair agent step for `problem-check`) when a step fails.

**plan mode**
: A read-only session mode (`mode: "plan"`) where write tools are withheld so the agent explores and writes a plan before you switch to act mode to make changes.

**project command**
: A shell command defined in `<project>/project.json` under `commands` (for example build, sim, lint, or synth). It appears as a button in the UI and, if listed in `agentTools`, as a zero-argument tool for the agent.

**raw vs harness vs cheap-first**
: Evaluation modes. **Raw** sends the prompt to the model once with no tools or retries. **Harness** runs the full agent loop with tools and checks. **Cheap-first** (`examples/eval/workflows/cheap-first.json`) gets one raw answer, checks it, and runs the repair agent only if the check fails.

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

**Try on both**
: Running the same task on two model servers in parallel (`src/try-both.ts`), each in its own git worktree or filtered source copy, then comparing both diffs and keeping one or discarding both.

**turn**
: One user message plus all model calls, tool calls, file edits, and checks that happen until the agent finishes or stops.

**walkthrough**
: A deterministic end-of-turn summary (`src/walkthrough.ts`) built from turn events without calling a model, listing changed files and check results.

**workflow**
: A JSON pipeline in `workflows/*.json` (`src/workflow.ts`) that chains `agent`, `command`, and `special` steps with `{placeholder}` substitution, `onFail` loops, and `parallel` groups.
