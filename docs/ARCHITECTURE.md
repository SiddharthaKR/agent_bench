# Architecture

Agent Bench is a small harness around local OpenAI-compatible model servers (LM Studio and Ollama).
It keeps prompts and tool lists short so local models stay fast, and it records every model call and tool call to disk.

## Request flow

```mermaid
flowchart LR
    UI["Desktop window (Electron) or Browser"] --> Web["Web UI (web/src/)"]
    Web --> HTTP["Local HTTP server (src/server/http.ts)"]
    HTTP --> Engine["Engine (src/engine.ts)"]
    Engine --> Session["Session (src/session.ts)"]
    Engine --> Workflow["Workflow (src/workflow.ts)"]
    Session --> Agent["Agent loop on pi-agent-core (src/agent.ts, src/model.ts)"]
    Workflow --> Agent
    Agent --> Tools["Tools (src/tools/, project.json, MCP)"]
    Agent --> Model["Model server (LM Studio / Ollama)"]
```

## Main parts

### Entry points and HTTP server

- **What it does:** Serves the built web app (`web/dist/`), handles REST and SSE endpoints under `/api/`, validates `Host` and `Origin` headers so only local callers can connect, and streams live session, workflow, and PTY events.
- **Main files:** [`src/server/main.ts`](../src/server/main.ts), [`src/server/http.ts`](../src/server/http.ts), [`src/server/sse.ts`](../src/server/sse.ts), [`src/server/files.ts`](../src/server/files.ts), [`src/server/responses.ts`](../src/server/responses.ts).
- **Read first:** `startServer` in `src/server/main.ts`, then `createAppServer` in `src/server/http.ts`.

### Engine

- **What it does:** Loads `config.json` and `config.local.json`, discovers agents from `agents/` and workflows from `workflows/`, and creates sessions and workflow runs.
- **Main files:** [`src/engine.ts`](../src/engine.ts), [`src/config.ts`](../src/config.ts), [`src/shared/engine.ts`](../src/shared/engine.ts), [`src/shared/api.ts`](../src/shared/api.ts).
- **Read first:** `createEngine` in `src/engine.ts`.

### Agent loop and model wire protocol

- **What it does:** Loads an agent's `agent.json` and `prompt.md`, builds the system prompt, wires tools and `LoopGuard`, and runs the loop on `@earendil-works/pi-agent-core`. Instead of sending JSON tool schemas, `src/model.ts` describes tools in the system prompt and parses `@tool ... @end` blocks from the model's text reply (`src/protocol.ts`).
- **No reply is dropped quietly:** some models (Gemma on Ollama) send a call in the server's own `tool_calls` field; `readReply` turns it into an `@tool` block (`nativeCallText`). If the server says `tool_calls` but no call arrives, the model is asked again. An answer cut at the token limit adds a note in the chat. The model's thinking travels with each answer (`thinking` on the `agent` event).
- **Main files:** [`src/agent.ts`](../src/agent.ts), [`src/model.ts`](../src/model.ts), [`src/protocol.ts`](../src/protocol.ts), [`src/guard.ts`](../src/guard.ts).
- **Read first:** `runAgent` in `src/agent.ts`, then `toChatMessages` and `createStreamFn` in `src/model.ts`.

### Tools

- **What it does:** Provides built-in tools (`ToolSpec`) for files, compile/simulate, testbench checks, calculators, VCD waveforms, register-map generation, and user questions. Every file path is checked to stay inside the workspace.
- **Main files:** [`src/tools/index.ts`](../src/tools/index.ts), [`src/types.ts`](../src/types.ts), [`src/tools/`](../src/tools/), [`src/calc/`](../src/calc/), [`src/wave/`](../src/wave/), [`src/regmap/`](../src/regmap/).
- **Read first:** `ToolSpec` in `src/types.ts` and `ALL_TOOLS` in `src/tools/index.ts`.

### Sessions, checkpoints, and plan mode

- **What it does:** Manages one interactive chat on the Work screen (`src/session.ts`). Each user turn creates a checkpoint (`src/checkpoints.ts`) that saves the previous contents of any edited file so you can restore files, chat, or both. In **plan mode** (`mode: "plan"`), write tools are held back so the agent only reads and writes a plan until you switch to act mode. At the end of a turn, `buildWalkthrough` (`src/walkthrough.ts`) builds a summary of changed files and check results from the turn's events without calling a model.
- **Main files:** [`src/session.ts`](../src/session.ts), [`src/checkpoints.ts`](../src/checkpoints.ts), [`src/walkthrough.ts`](../src/walkthrough.ts), [`src/diff.ts`](../src/diff.ts).
- **Read first:** `createSession` in `src/session.ts` and `recordFileBeforeWrite` in `src/checkpoints.ts`.

### Context and compaction

- **What it does:** Estimates prompt size using `CHARS_PER_TOKEN` (3 characters per token) against the server's `contextTokens` (`DEFAULT_CONTEXT_TOKENS` is 32768). Before each model call, `trimContext` shortens old tool results and `fitContext` drops or compacts older turns. When usage nears the budget, `compactContext` asks the model for a short summary (`COMPACT_PROMPT`) while the full history remains in the trace. Projects can also keep persistent notes in `.agentbench/NOTES.md` via `update_notes`, and `AGENTS.md` in the project root is read at session start.
- **Main files:** [`src/context.ts`](../src/context.ts), [`src/tools/update_notes.ts`](../src/tools/update_notes.ts).
- **Read first:** `fitContext` and `compactContext` in `src/context.ts`.

### Skills, MCP, and agents

- **What it does:**
  - **Agents:** Folders under `agents/<id>/` with `agent.json` (name, tools, skills, limits, subagents, MCP servers) and `prompt.md`. Editable in the Agents screen via `src/agent-store.ts`.
  - **Skills:** Markdown files under `agents/<id>/skills/*.md` loaded on demand with `use_skill` (`src/skills.ts`). `src/skill-import.ts` imports `SKILL.md` files from a folder or git URL; `src/skill-learn.ts` proposes new skills from passing turns.
  - **Subagents:** An agent can delegate to child agents listed in `subagents` using `ask_agent` (`src/subagent.ts`), which run with a fresh context and return a short summary.
  - **MCP:** Connects to stdio Model Context Protocol servers (`@modelcontextprotocol/sdk`) configured per agent (`src/mcp.ts`), with environment secrets resolved from `config.local.json` (`src/config.ts`).
- **Main files:** [`src/agent-store.ts`](../src/agent-store.ts), [`src/skills.ts`](../src/skills.ts), [`src/skill-import.ts`](../src/skill-import.ts), [`src/skill-learn.ts`](../src/skill-learn.ts), [`src/mcp.ts`](../src/mcp.ts), [`src/subagent.ts`](../src/subagent.ts), [`agents/`](../agents/).
- **Read first:** `loadSkills` in `src/skills.ts` and `parseMcpJson` in `src/mcp.ts`.

### Project commands (`project.json`) and starters

- **What it does:**
  - **`project.json`:** Defines per-project shell commands (build, sim, lint, synth) and lists which ones are exposed to the agent as zero-argument tools (`agentTools`). Built-in Vivado and Vitis HLS Tcl presets live in `src/command-presets.ts`.
  - **Starters:** Detect existing FPGA/HLS/Git projects (`src/starters/detect.ts`) and scaffold missing files (`project.json`, Tcl scripts, `AGENTS.md`, `.gitignore`, skeleton HDL/C++) using board/part presets (`BOARD_PRESETS`, `PART_PRESETS`).
- **Main files:** [`src/project.ts`](../src/project.ts), [`src/project-tools.ts`](../src/project-tools.ts), [`src/command-presets.ts`](../src/command-presets.ts), [`src/starters/index.ts`](../src/starters/index.ts), [`src/starters/templates.ts`](../src/starters/templates.ts), [`src/starters/types.ts`](../src/starters/types.ts).
- **Read first:** `parseProjectConfig` in `src/project.ts` and `applyStarter` in `src/starters/index.ts`.

### Terminal (PTY)

- **What it does:** Runs interactive shells in the bottom panel using `node-pty` on the server (`src/pty.ts`) and `xterm.js` in the browser (`web/src/work/XtermPane.tsx`, `web/src/work/TerminalTabs.tsx`). Supports multiple tabs, splits, and "Send to agent" (copies recent terminal lines into the chat). Falls back to one-shot command execution if `node-pty` cannot load.
- **Main files:** [`src/pty.ts`](../src/pty.ts), [`web/src/work/XtermPane.tsx`](../web/src/work/XtermPane.tsx), [`web/src/work/TerminalTabs.tsx`](../web/src/work/TerminalTabs.tsx), [`web/src/work/pty.ts`](../web/src/work/pty.ts).
- **Read first:** `createPtyManager` in `src/pty.ts`.

### Git option and Try on both

- **What it does:**
  - **Git:** When the project is a git repository, `src/git.ts` provides diffs against `HEAD`, optional per-session branches with one commit per turn, and git worktrees.
  - **Try on both:** Runs the same task on two model servers in parallel (`src/try-both.ts`), each in its own git worktree (or a filtered source copy via `copyProjectSources` for non-git folders, skipping `.git`, `node_modules`, `runs`, `dist`, `.Xil`, `*.runs`, `*.cache`, `*.sim`). You compare both diffs and keep one (`keepTryBoth`) or discard both (`discardTryBoth`).
- **Main files:** [`src/git.ts`](../src/git.ts), [`src/try-both.ts`](../src/try-both.ts), [`web/src/work/TryBothView.tsx`](../web/src/work/TryBothView.tsx).
- **Read first:** `createTryBothRun` in `src/try-both.ts`.

### Saved runs and `run_workflow`

- **What it does:** Workflows (`workflows/*.json`) chain `agent`, `command`, and optional special steps (`judge`, `raw`), with `onFail` retry loops and `parallel` groups (never two agent steps on the same server at once). `src/run-store.ts` persists workflow run state atomically to disk so past runs appear on the Workflows screen after a restart. Inside a chat session, an agent with `run_workflow` in its `agent.json` tools can trigger a workflow directly (`src/session.ts`).
- **Main files:** [`src/workflow.ts`](../src/workflow.ts), [`src/run-store.ts`](../src/run-store.ts), [`src/session.ts`](../src/session.ts), [`workflows/`](../workflows/).
- **Read first:** `validateWorkflow` and `createWorkflowRun` in `src/workflow.ts`, then `attachWorkflowRunSaver` in `src/run-store.ts`.

### Traces

- **What it does:** Every agent run writes a `trace.jsonl` event stream and a `summary.json` file under a timestamped folder (`<YYYYMMDD-HHMMSS>-<label>`). The Trace screen reads these files to show model calls, token counts, timing, and tool results.
- **Main files:** [`src/trace.ts`](../src/trace.ts), [`src/traces.ts`](../src/traces.ts), [`src/shared/trace.ts`](../src/shared/trace.ts), [`web/src/trace/TraceScreen.tsx`](../web/src/trace/TraceScreen.tsx).
- **Read first:** `createTrace` in `src/trace.ts` and `readTrace` in `src/traces.ts`.

### Desktop app (Electron)

- **What it does:** Wraps the same Node server and built `web/dist/` UI in an Electron window (`desktop/main.mjs`), with native menus, folder picker dialog, and saved window bounds (`desktop/window-state.mjs`). `src/app-paths.ts` (`appPaths`) separates read-only bundled resources (`resourcesDir`) from writable user data (`userDataDir`) when packaged.
- **Main files:** [`desktop/main.mjs`](../desktop/main.mjs), [`desktop/preload.cjs`](../desktop/preload.cjs), [`desktop/build-server.mjs`](../desktop/build-server.mjs), [`desktop/launch.mjs`](../desktop/launch.mjs), [`src/app-paths.ts`](../src/app-paths.ts).
- **Read first:** `appPaths` in `src/app-paths.ts` and `desktop/main.mjs`.

### Plug-in seams used by `examples/`

Deleting `examples/eval/` never breaks the core app because it connects only through three optional seams:

1. **Workflow special steps:** `WorkflowDeps.runSpecial` in `src/workflow.ts` and `CoreEngine.createSpecialWorkflowRun` in `src/engine.ts` let a plug-in execute non-core step types (`judge`, `raw`).
2. **Server routes and workflow folders:** `src/server/main.ts` checks if `examples/eval/plugin.ts` exists and calls `registerEval(...)`, which appends to `extraWorkflowDirs` and `extraRoutes` (`RouteHandler[]` passed to `createAppServer` in `src/server/http.ts`).
3. **Web UI plug-in:** `web/src/eval-plugin.ts` uses `import.meta.glob("../../examples/eval/web/plugin.tsx", { eager: true })` at build time. When `examples/eval/` is present, `examples/eval/web/plugin.tsx` calls `registerEval({ ResultsScreen, EvalPanel })`; when absent, `getEvalPlugin()` returns `null` and the build still succeeds.

### Web app conveniences (2026-11-28 and 29)

- **Settings menu:** the gear at the bottom of the left bar. `web/src/settings.tsx` (`useSettings`, `SettingsMenu`) holds show thinking, send file/selection, sticky folders, beginner guides and theme, saved in browser storage `ab.settings`. Every screen gets them as `props.settings` (`ScreenProps` in `web/src/App.tsx`).
- **Beginner guides:** the first-use tour (`web/src/guide/`) and the Workflow tutorial (`web/src/workflows/tutorial.ts`, `TutorialTour.tsx`). `AGENT_BENCH_GUIDES=off` hides both for a whole setup (`guidesEnabled` in `src/config.ts`, sent as `guides` in `/api/config`).
- **Chat context chips:** `web/src/work/context-chips.tsx`: the open file goes as its path, a selection as text (`withContext`).
- **Work screen panels:** `web/src/work/panel-visibility.tsx` (folding headers, close, "Show closed panel"), `web/src/work/panels.ts` (sizes, no small maximum), `SessionPicker.tsx` (rename/delete per session), `RepoMapTree.tsx` (repo map as folders).
- **General agent and `run_shell`:** `agents/general/`, `src/tools/run_shell.ts`; with "Ask me before edits" on, each command waits as a `run_shell: <command>` card (`src/session.ts`). The default agent is chosen by `web/src/agent-choice.ts`.
- **Markdown:** `web/src/markdown.tsx`, our own renderer that builds React elements only (no raw HTML); being wired into chat answers and a `.md` preview.

## Where data lives

| Data | Dev / CLI (`npm run app`) | Packaged desktop app |
|---|---|---|
| Shipped defaults (model servers, commands) | `config.json` in repo root | `resourcesDir/config.json` (read-only) |
| Local overrides (server URLs, model IDs, MCP env) | `config.local.json` in repo root | `<userData>/config.local.json` |
| Shipped agents and skills | `agents/<id>/` in repo root | `resourcesDir/agents/<id>/` (read-only) |
| Custom or edited agents and skills | `agents/<id>/` in repo root | `<userData>/agents/<id>/` (overrides shipped) |
| Shipped workflows | `workflows/*.json` in repo root | `resourcesDir/workflows/*.json` |
| Saved chat sessions & checkpoints | `runs/sessions/<id>/` | `<userData>/runs/sessions/<id>/` |
| Saved workflow runs | `runs/workflow-runs/<id>/run.json` | `<userData>/runs/workflow-runs/<id>/run.json` |
| Agent traces (`trace.jsonl`, `summary.json`) | `runs/<YYYYMMDD-HHMMSS>-<label>/` | `<userData>/runs/<YYYYMMDD-HHMMSS>-<label>/` |
| Eval runs & scored results (`examples/eval/`) | `runs/eval-runs/`, `runs/verilog-eval-app/`, `runs/results.jsonl` | `<userData>/runs/...` |
| Desktop user data folder (`<userData>`) | — | `~/.config/Agent Bench` (Linux), `%APPDATA%\Agent Bench` (Windows) |
| Per-project settings & notes | `<project>/project.json`, `<project>/AGENTS.md`, `<project>/.agentbench/NOTES.md` | Same (inside the open project folder) |
| Your UI settings (gear menu), panel sizes, open/closed panels | Browser storage: `ab.settings`, `ab.panel.*`, `ab.open.*`, `ab.fold.*` | The desktop app's browser profile in `<userData>` |
| Beginner guides on/off for a whole setup | Environment variable `AGENT_BENCH_GUIDES=off` | Same |
