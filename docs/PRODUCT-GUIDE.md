# Agent Bench: Product and Engineering Guide

This guide is for a new engineer who has to build, run, debug and extend Agent Bench. It was written from the code on 2026-12-17 (version `0.2.0-preview.7`, `package.json:3`). Every claim cites `path:line` or `path` plus a symbol. Line numbers drift: search for the symbol if a line is off.

It builds on, and does not replace, these documents: [ARCHITECTURE.md](ARCHITECTURE.md) (module map and data locations), [GLOSSARY.md](GLOSSARY.md), [HOWTO.md](HOWTO.md), [server.md](server.md), [JAPANESE-UI.md](JAPANESE-UI.md), [HARNESS-IMPROVEMENT-PLAN.md](HARNESS-IMPROVEMENT-PLAN.md) (the execution queue that owns implementation order) and [../AGENTS.md](../AGENTS.md) (rules for anyone changing the code).

Where the code is partial, or I could not confirm something, the text says so. Nothing here describes a planned feature as if it existed. Section 17 lists known gaps as current state, not as promises.

Contents

1. What it is and who it is for
2. System architecture
3. Repository map
4. Core engine
5. Model layer
6. Tools
7. Agents, skills, workflows, subagents
8. Verification and evidence
9. Configuration
10. The web UI
11. Desktop and packaging
12. Evals and the factory
13. Model setup guide
14. Extending the product
15. Testing
16. Glossary
17. Known limitations and gaps
18. Troubleshooting
19. Security and safety model
20. Performance notes
21. Life of a request: fixing a Verilog bug

---

## 1. What it is and who it is for

Agent Bench is a local-first harness that lets a small or mid-size local language model do engineering work, mainly AMD/Xilinx FPGA work, through an OpenAI-compatible server (LM Studio or Ollama). The model never gets a framework of JSON tool schemas by default. The harness describes a short list of tools in the system prompt, reads `@tool` blocks from the model's text, runs the tool, and feeds back a short result. Every model call and tool call is recorded to disk (`README.md`, `docs/ARCHITECTURE.md`).

The stated goal, from `AGENTS.md`, is to turn a written specification and approved target into an independently verified FPGA bitstream from a clean workspace, and, for repairs, to make small reviewable changes that preserve working behaviour. Three outcomes are kept separate: starter completion, clean-start autonomy and physical hardware validation. Today the shipping product is the interactive chat plus workflows. The end-to-end autonomous path (section 12) is under construction and tracked in the plan.

Who uses what:

| User | Screen | What they do |
|---|---|---|
| Engineer doing daily work | **Work** | VS Code-style screen: file tree, editor tabs, terminal, Problems/Output, waveform viewer, and an agent chat. Edits and commands wait for approval (Run / Skip / Accept) unless YOLO is on. |
| Someone configuring behaviour | **Agents** | Edit `agent.json`, `prompt.md`, skills, MCP servers and the shared tool/MCP library. |
| Anyone checking what happened | **Trace** (Traces) | Per-run list of model calls, token counts, timings, tool results, guard events. |
| Someone repeating a procedure | **Workflows** | Multi-step JSON workflows: agent steps, command steps, retries (`onFail`), parallel groups, Draft with AI, tutorial. |
| Owner running benchmarks | **Evals** (plug-in, Lab tools only) | Model and hardware performance; VerilogEval, RTLLM, CVDP, project tasks. |
| Other | **Calculators**, **Help** | Fixed-point, CORDIC, CRC and sizing calculators; in-app reference. |
| Factory/autonomous work | Workflows screen factory panels plus CLI scripts | Hybrid FPGA factory and clean-start runs (section 12). |

Screens come from the `views` array in `web/src/App.tsx:55-62` and the `View` type in `web/src/navigation.ts:1`.

### English and Japanese editions

There is one code base. The Japanese edition is the same app started with a `?lang=ja` URL parameter (`web/src/i18n.ts:6-10`) and exposes only three screens: Work, Agents, Traces (`localizedView` in `web/src/i18n.ts:16`; `docs/JAPANESE-UI.md`). In Japanese mode `web/src/App.tsx` hides Workflows, Evals, Calculators and Help (`App.tsx:237-275` uses `!japanese &&` guards) and the beginner guides (`App.tsx:102`). Interface labels come from a local dictionary. Code, logs, filenames, tool output and model identifiers are never translated. New Japanese sessions add one system-prompt sentence asking for Japanese prose (`src/session.ts:330`), nothing more. The window title stays English in both editions (`docs/JAPANESE-UI.md`).

The rule in `AGENTS.md` is binding: every change must account for Japanese as well as English.

---

## 2. System architecture

### 2.1 Processes

```
                         one machine
 +---------------------------------------------------------------+
 |  Electron main process (desktop/main.mjs)                     |
 |    - claimInstance (single instance lock)                     |
 |    - startServer() from src/server/main.ts  (in-process)      |
 |    - BrowserWindow (sandbox:true, contextIsolation:true)      |
 |         loads http://127.0.0.1:<random port>/?lang=ja|(none)  |
 |                                                               |
 |   Embedded Node HTTP server  (src/server/http.ts)             |
 |     serves web/dist + /api/* + SSE streams                    |
 |        |                                                      |
 |        +-- Engine (src/engine.ts)  -> Session / WorkflowRun   |
 |        |       |                                              |
 |        |       +-- Agent loop (src/agent.ts, pi-agent-core)   |
 |        |              |                                       |
 |        |              +-- tools (src/tools/*, MCP, hosts)     |
 |        |              +-- model stream (src/model.ts) --------+---> LM Studio / Ollama
 |        |                                                      |      (HTTP, OpenAI-compatible)
 |        +-- node-pty shells (src/pty.ts) -> bottom terminal    |
 +---------------------------------------------------------------+

  Other entry points that reuse the same engine:
    npm run app      -> src/server/main.ts (browser, no Electron)
    npm run agent    -> src/cli.ts         (one agent, one task, no UI)
    npm run workflow -> src/cli-workflow.ts
    bench            -> bin/bench.mjs -> src/bench.ts (terminal chat; uses the
                        running app if AGENT_BENCH_URL answers, else starts its own server)
```

Facts behind the diagram:

- Electron starts the server in-process on port 0 and host `127.0.0.1` (`desktop/main.mjs`, `startServer({... port: 0, host: "127.0.0.1" ...})`). In development it loads TypeScript through `tsx/esm/api`; when packaged it imports `desktop/server-bundle.mjs` built by `desktop/build-server.mjs`.
- `startServer` (`src/server/main.ts:27`) loads the optional eval plug-in, builds the engine with `createEngine`, recovers interrupted Vivado jobs with `recoverJobs`, creates the HTTP server with `createAppServer`, and listens.
- `npm run app` runs `src/server/main.ts` directly; defaults are port 4600, host `127.0.0.1`, folder `process.cwd()` (`main.ts`, `option(...)` calls at the bottom). It prints a warning when the host is not loopback.
- The `bench` terminal chat is documented in `README.md` and `docs/ARCHITECTURE.md` ("Terminal chat `bench`"); `src/bench.ts` main reads `AGENT_BENCH_URL`, probes it with `reachable`, and falls back to `startServer` on port 0.

### 2.2 Request flow, message to result

```
 user types a message in the Work chat
   web/src/work/sessions.ts  POST /api/sessions/<id>/message
   src/server/http.ts        route(): sessionRoute regex (line ~1024) -> session.send(...)
   src/session.ts            run(): LoopGuard reset, emit status "working", agent.prompt(text)
   pi-agent-core Agent       transformContext() trims/compacts messages
   src/model.ts              createStreamFn(): POST {baseUrl}/chat/completions (stream:true)
   model replies             text with an "@tool name ... @end" block (or a native tool_calls)
   src/model.ts              readReply -> recoverNativeCall -> parseReply -> checkCall
   Agent                     beforeToolCall (session.ts:722): plan-mode check, guard,
                             protected-file refusal, approval card (requestApproval)
   src/agent.ts toAgentTool  spec.run(args, ctx)  -> ToolOutput { ok, text, ... }
   Agent                     afterToolCall: compile-after-edit, sim failure debug
   tool result text          rendered as "@result <name> ok|error" and sent back to the model
   ...repeats until the model replies without a @tool block...
   src/walkthrough.ts        buildWalkthrough(): files, checks, verdict (no model call)
   SSE events                /api/sessions/<id>/events -> web Feed renders cards
```

### 2.3 Where state lives on disk

Locations differ between a repository run and the packaged app (`src/app-paths.ts:19`, `appPaths`):

| Data | Repo / `npm run app` | Packaged desktop app |
|---|---|---|
| Shipped config | `config.json` (repo root) | `<resources>/config.json`, read only |
| Local overrides | `config.local.json` (repo root) | `<userData>/config.local.json` |
| Agents | `agents/<id>/` | `<userData>/agents/<id>/` first, then `<resources>/agents/<id>/` |
| Workflows | `workflows/*.json` | shipped in `<resources>/workflows`, user copies in `<userData>/workflows` (`src/engine.ts:62-67`) |
| Sessions | `runs/sessions/<id>/` with `session.json`, `state.json`, `summary.json`, `checkpoints/` (`src/server/http.ts:132,139,215`; `src/checkpoints.ts:49`) | same under `<userData>/runs` |
| Traces | `runs/<YYYYMMDD-HHMMSS>-<label>/trace.jsonl` + `summary.json` (`src/trace.ts:18-60`) | same under `<userData>/runs` |
| Workflow runs | `runs/workflow-runs/<id>/run.json` (`src/run-store.ts`) | same |
| Vivado builds | `<project>/runs/vivado_build/<top>/attempts/<n>/` (`src/tools/vivado_build.ts`) | same |
| Project notes / logs / fetched files | `<project>/.agentbench/NOTES.md`, `.agentbench/logs/`, `.agentbench/fetched/`, `.agentbench/cloud-log.jsonl` | same |
| Window state, preferences | not applicable | `<userData>/window-state.json`, `<userData>/preferences.json` (`desktop/main.mjs`) |
| UI settings | browser storage keys `ab.settings`, `ab.panel.*`, ... | the app's browser profile in `<userData>`; selected keys are mirrored into `preferences.json` (`desktop/preferences.mjs`) |
| Error library | `library/errors/*.json` | `<resources>/library/errors` via `AGENT_BENCH_LIBRARY_DIR` (`desktop/main.mjs`) |

`<userData>` is `%APPDATA%\Agent Bench` on Windows and `~/.config/Agent Bench` on Linux (`docs/ARCHITECTURE.md`). The Japanese edition uses a separate application identity, so a separate profile (`desktop/build-config.cjs:16-18`).

---

## 3. Repository map

| Path | Purpose |
|---|---|
| `src/` | Everything server-side. TypeScript run directly with `tsx`; no separate compile step for the server in development. |
| `src/session.ts` (1262 lines) | Interactive chat session: approvals, plan mode, checkpoints, compaction, escalation, events. |
| `src/agent.ts` (763) | Agent loading (`loadAgent`) and the non-chat run loop (`runAgent`). Used by workflows, CLI and subagents. |
| `src/engine.ts` (538) | `createEngine`: config + agent + workflow lookup, builds sessions and workflow runs. |
| `src/model.ts` (680) | OpenAI-compatible streaming client and tool-call parsing. |
| `src/protocol.ts` | The `@tool ... @end` text protocol: `parseReply`, `renderToolHelp`. |
| `src/native-calls.ts`, `src/harmony.ts` | Recovery of tool calls written in other models' native formats. |
| `src/context.ts` | Token estimates, `trimContext`, `fitContext`, `compactContext`. |
| `src/guard.ts` | `LoopGuard`: repeated calls, denial counts, repeated failures, call limit. |
| `src/escalate.ts`, `src/speculative.ts` | Optional escalation to a bigger server; LM Studio draft-model probing and loaded-context discovery. |
| `src/checkpoints.ts` | Per-turn file snapshots and restore. |
| `src/walkthrough.ts`, `src/fpga/evidence.ts`, `src/fpga/signoff.ts` | Turn summary and the verification verdict. |
| `src/debug-failure.ts` | Simulation failure fingerprint and RTL-vs-bench classification. |
| `src/skills.ts`, `src/skill-import.ts`, `src/skill-learn.ts` | Skill loading, import from folders/git, learned-skill proposals. |
| `src/agent-store.ts` | Read/write agent folders for the Agents screen. |
| `src/mcp.ts` | MCP client (stdio and streamable HTTP) turning remote tools into `ToolSpec`s. |
| `src/config.ts` | `loadConfig` and merge rules for `config.json` + `config.local.json`. |
| `src/workflow.ts` (1496) | Workflow validation and execution (`validateWorkflow`, `createWorkflowRun`). |
| `src/run-store.ts`, `src/traces.ts`, `src/trace.ts` | Persistence of workflow runs; trace reading and writing. |
| `src/project.ts`, `src/project-tools.ts`, `src/project-context.ts`, `src/command-presets.ts` | `project.json`, the zero-argument project command tools, the project profile put in the prompt, built-in Vivado/HLS Tcl presets. |
| `src/repo-map.ts` | `repo_map` tool: compact module/port map. |
| `src/git.ts`, `src/try-both.ts` | Git helpers, per-session branches, Try on both. |
| `src/pty.ts` | Terminal shells via `node-pty` (`createPtyManager`, `benchEnv`). |
| `src/server/` | `main.ts` (start), `http.ts` (routes), `sse.ts`, `files.ts`, `plot-export.ts`, `gtkwave.ts`, `wireshark.ts`. |
| `src/tools/` | Built-in tools, one file per tool or family (section 6). `hosts/`, `net/`, `ip/`, `research/` subfolders. |
| `src/wave/`, `src/regmap/`, `src/calc/`, `src/rtl/` | VCD waveform tools, register-map generator, calculators, driver tracing. |
| `src/fpga/` | Evidence, signoff, Vivado loop, timing goals, HLS checks, block-design address map. |
| `src/factory/`, `src/autonomous/` | Factory supervisor and the clean-start / autonomous-design pipeline (section 12). |
| `src/cloud/` | Optional `ask_cloud` helper with redaction. |
| `src/error-library/` + `library/errors/` | Known errors, causes and fixes; hint matching. |
| `src/shared/` | Types shared with the web app (`api.ts`, `engine.ts`, `trace.ts`, ...). The web build imports these directly. |
| `src/starters/` | Project detection and scaffolding. |
| `agents/<id>/` | Shipped agents (`agent.json`, `prompt.md`, `skills/`). |
| `workflows/` | Shipped workflow JSON files. |
| `web/` | Vite + React UI (`web/src`), its own `package.json`. |
| `desktop/` | Electron main/preload, builders, helpers (`.mjs`). |
| `scripts/` | `test-windows.mjs`, `linux/setup.sh`, `linux/build-desktop.sh`, `linux/install-desktop-entry.sh`. |
| `bin/` | `bench` shim scripts (`bench`, `bench.cmd`, `bench.mjs`), `factory-job.mjs`. |
| `examples/eval/` | Optional eval add-on (plug-in). Deleting it never breaks the core app. |
| `examples/` (other) | `network`, `rfsoc`, `pyrpl`, `factory`, `autonomous`, `workflows` samples. |
| `evals/`, `evals-external/`, `external/` | Local benchmark material (some are untracked per `git status`; `external/verilog-eval` is cloned by the user). |
| `test/` | Vitest tests (about 235 entries). Web tests sit beside their sources in `web/src`. |
| `docs/` | Documentation, plans, evidence. |
| `runs/` | Output: traces, sessions, results (not source). |
| `shareable-harness-v1/` | A separate 7-file replica of the harness idea with its own `node --test` suite; excluded from Vitest (`vitest.config.ts`). |
| `dist-desktop/`, `dist-desktop-ja/` | Packaging output. |

---

## 4. Core engine

### 4.1 Engine

`createEngine(options)` (`src/engine.ts:53`) returns a `CoreEngine`. Its inputs are `EngineOptions` (`engine.ts:32`): `root` (config, agents, workflows), `dataDir` (writable runs and `config.local.json`), `agentsDirs`, `extraWorkflowDirs` (added by plug-ins) and `defaultFolder`.

What it does:

- `readConfig()` calls `loadConfig(root, <dataDir>/config.local.json)` on every use, so edits to config apply to the next session without a restart.
- `pickServer(id, model)` returns the named `ServerConfig`, optionally with a model override; an unknown id throws `No model server named "<id>" in config.json.` (`engine.ts` near line 90).
- `agentDirOf(id)` validates `/^[A-Za-z0-9_-]+$/` and searches `agentsDirs` in order (user data before shipped).
- `listServerModels` (`engine.ts:150`) asks the server which models are loaded (LM Studio native catalog or the plain `/v1/models`) and reports `reachable` and per-model `contexts`.
- `createSession` (`engine.ts:162`) picks the server, calls `withLoadedContext` (`src/speculative.ts:124`; fills `contextTokens` from the loaded model only when the profile has none), checks the folder is an absolute existing directory, and calls `createSession` from `src/session.ts`.
- Workflow runs are created via `createWorkflowRun` (`src/workflow.ts:469`); special step types (`judge`, `raw`) are delegated to plug-ins through `WorkflowDeps.runSpecial` (see section 12).

### 4.2 Session lifecycle (`src/session.ts`)

`createSession(options: SessionOptions)` (`session.ts:216`) returns a `ResumableSession` (`session.ts:200`). `SessionOptions` (`session.ts:60`) carries the agent folder, workspace, server, commands, `askFirst`, `yolo`, `mode`, `effort`, `branch`, `loadNotes`, `projectContext`, `responseLanguage`, hosts, cloud, MCP library and more.

Setup order inside `createSession`, as the code reads:

1. If `branch` is requested, require a git repo and a clean tree, then create branch `agent/<8 chars of id>` (`session.ts:217-227`).
2. Load `project.json` (`loadProjectConfig`) and note which commands are `agentTool`s.
3. `loadAgent(agentDir, {chat: true, ...})` builds tool specs and the system prompt (section 7).
4. Resolve and connect MCP servers (`connectMcp`), then append their tools to the prompt.
5. Add late tools: `update_notes`, `repo_map`, `run_workflow`, `propose_workflow` (each appended with `renderToolHelp` re-rendered, `session.ts:253-318`), then project command tools (`buildProjectCommandTools`).
6. Append to the system prompt: optional Japanese sentence, `## Open folder`, `## Project instructions` from `AGENTS.md` (capped at `MEMORY_CAP` = 6000 chars, `session.ts:158`), the project profile and `CODING_WORKFLOW_GUIDANCE` when `projectContext === true` (`session.ts:341-346`), `## Project notes` from `.agentbench/NOTES.md` unless `loadNotes === false` (`session.ts:349-352`), and `## Earlier session` for Continue from.
7. Build the two tool sets and prompts: act mode uses all specs; plan mode uses only `READ_ONLY_TOOLS` (`session.ts:110-134`) and appends a "Plan mode (on now)" paragraph (`session.ts:361-364`).
8. Create a `Agent` from `@earendil-works/pi-agent-core` with `toolExecution: "sequential"` (`session.ts:634-640`), a `streamFn`, `transformContext`, `beforeToolCall` and `afterToolCall`.

Modes. `SessionMode = "act" | "plan"` (`session.ts:58`). In plan mode, `beforeToolCall` blocks any tool outside `READ_ONLY_TOOLS` with "Plan mode is read-only; switch to Act mode to change files or run commands." (`session.ts:724-727`). `run_shell` and every edit tool are not read-only, so they are blocked.

Approvals. Two switches: `askFirst` (default from the UI "Ask me before edits") and `yolo` (per session, saved with the session, off by default).

- `requestApproval(request, ask)` (`session.ts:498`): the card is `pending` only if `ask && !yolo`; otherwise it is emitted already `accepted`. A pending card waits on a promise in `waiting` until `resolve(id, accept)` is called from the UI (`POST .../resolve`).
- File edits always produce a proposal card with a line diff (`planFileChanges` in `src/tools/file_changes.ts:26`). With ask-first off or YOLO on the card is shown already accepted.
- `run_shell` and `ask_agent` are "delegation" calls. They produce a card and wait only when `askFirst` is on (`session.ts:799`: `preview && (!delegation || askFirst || yolo)`), then `requestApproval(..., askFirst)`.
- Host commands (`host_run`, `host_start`) go through `classifyHostCommand`; `deny` always refuses, `ask` always asks (even in YOLO, `requestApproval(..., true)` still resolves to accepted under YOLO because `ask && !yolo` is false). Network tools (`net_iperf`, ...) ask when `askRemote` or YOLO (`session.ts:767`).
- MCP tools are exempt from the approval path: after the loop guard, `if (mcpNames.has(toolCall.name)) return undefined;` (`session.ts:734`). They are not checked for protected files and never wait for approval. This is current behaviour; see section 19.
- When the user rejects a card the tool gets "The user rejected this change. Do not repeat it. ..." (`session.ts:813`).

Checkpoints. Each user turn calls `initTurnCheckpoint` (`src/checkpoints.ts:73`). Before a write tool runs, `recordFileBeforeWrite` (`checkpoints.ts:78`) saves the file's previous bytes under `runs/sessions/<id>/checkpoints/<turn>/`. Files over 5 MB (`MAX_CHECKPOINT_BYTES`, `checkpoints.ts:7`) are flagged not restorable and the tool result gets "Note: <file> is over 5 MB and is not restorable by checkpoints." (`session.ts` afterToolCall). `finalizeTurnCheckpoint` records hashes after the turn. Restore: `previewRestoreToTurn` (`checkpoints.ts:242`) classifies each file as `restore`, `delete`, `conflict` or `not_restorable`; `restoreFilesToTurn` (`checkpoints.ts:256`) applies it; the session method `restoreCheckpoint(turn, "files"|"chat"|"both", overwriteConflicts)` is exposed on the API as `POST /api/sessions/<id>/restore`, which requires the session to be idle ("Stop this session before restoring.", `http.ts`).

Compaction. `transformContext` (`session.ts:~644`) runs before every model call: `trimContext`, apply any earlier compaction, then if the estimated tokens exceed 85% of the budget call `compactContext` with the session's summarizer; otherwise `fitContext`. Success adds the note "Context compacted: A -> B tokens" to the chat and trace. A failed summary falls back to trimming and notes "Context compaction failed; trimmed older messages." The user can force it with `compact()` (`session.ts:1143`, `POST .../compact`), which says "Nothing to compact yet." when there is nothing in the middle. Details in `src/context.ts` (section 20).

Escalation. `EscalationTracker` (`src/escalate.ts:66`) counts failing check tools (`isCheckTool`: `compile|run_sim|check|judge|lint|sim` plus extras like `vivado*`, `xsim`, `vitis*`, and project tool names). After `ESCALATE_AFTER_FAILS = 2` failed checks it moves the session to the first reachable server in the agent's `escalate` list (`escalate.ts:3`, `checkServerReachable`), recorded as a trace event `escalate` (`session.ts:~716`). It is off by default (`SessionOptions.escalate`; `enabled` also needs `options.servers`). After escalation `setEffort` does nothing (`session.ts:1087-1089`).

Subagents. If `agent.json` lists `subagents` (or `chatSubagents` in a chat), `loadAgent` adds an `ask_agent` tool, but only at depth 0 (`agent.ts` in `loadAgent`: `(options.depth ?? 0) === 0`). `createSubagentRunner` (`src/subagent.ts:43`) runs the child with `runAgent` at depth+1, fresh context, the remaining time budget of the parent, and returns the child's `finalText` clipped to 1500 characters, prefixed `<name> finished:` or `<name> could not finish (<reason>).`

Notes and memory. The only persistent per-project memory is one file, `.agentbench/NOTES.md` (`NOTES_PATH`, `src/tools/update_notes.ts:7`). `update_notes` replaces the whole file; the default cap is `MAX_NOTES_CHARS = 4000` (`update_notes.ts:8`), configurable per session via `notesLimit`. Notes are read into the prompt at session start (not re-read mid-session). `src/notes.ts` supports archiving (`archiveNotes` to `.agentbench/notes-archive`) and drafting (`draftNotes`) for the **+ Notes** dialog. `AGENTS.md` in the project root is the other memory-like input (read-only, 6000 char cap).

Persistence. The HTTP layer saves `session.json` (info) and `state.json` (`session.snapshot()`: events, messages, counter, mode, turn) after changes (`src/server/http.ts:132,139`), and `summary.json` for "Continue from" (`http.ts:215`). A saved session can be reopened with `openSession` and `restore(saved)`.

### 4.3 The agent loop (`src/agent.ts`)

The same loop runs in three places: chat (`session.ts`), non-chat runs (`runAgent`, `agent.ts:392`, used by workflow agent steps, the CLI and subagents) and the factory. Differences: `runAgent` has no approvals, writes its own trace, and ends with a result object (`RunResult`, `agent.ts:155`, `EndReason = "done"|"loop"|"limit"|"error"|"aborted"|"time"`, `agent.ts:153`).

What the loop adds around the pi-agent-core `Agent`:

- `toAgentTool(spec, ctx)` (`agent.ts:208`) wraps a `ToolSpec` as an `AgentTool` with a typebox schema, catches thrown exceptions as `"<tool> crashed: <message>"`, and returns `details` (build evidence, plots, sim outcome).
- `makeInvalidTool` (`agent.ts:268`) is the stand-in for an unreadable call. It returns the parse problem plus an exact skeleton of the tool's call format (`formatToolSkeleton`, `agent.ts:239`), so the model sees what to write.
- `LoopGuard` (`src/guard.ts:54`; section 4.4).
- Reminders: `SAVE_REMINDER` when the model put code in its reply but saved nothing (`hasUnsavedCode`, `agent.ts:195`; at most once); `FINAL_CHECK_FAILED` when a non-chat run finishes while changed Verilog fails compile (`agent.ts:~702`); in chat, `VERIFY_AFTER_EDIT_REMINDER` when source changed with no passing check, and `READ_BEFORE_ANSWER_REMINDER` when a question names an existing project file but no tool was called (`session.ts:155-157`).
- Deadline: `createDeadline` (`src/deadline.ts`) aborts the agent after `maxSeconds` and pauses while a question is waiting for the user.
- Prompt markers: `applyToolMarkers` (`agent.ts:304`) drops prompt lines whose `[needs: ...]`, `[without: ...]` or `[policy: rewrite|minimal]` condition does not match the run's tools (section 7).

### 4.4 Loop guard

`LoopGuard` (`src/guard.ts:54`). Defaults: `maxRepeats = 2`, `maxBlocks = 3`, `maxCalls = agent.json.maxTurns ?? 40`, `maxDenials = 3`. The exact messages a model or user sees:

| Situation | Message (source) |
|---|---|
| Same call repeated | `Blocked: you made this exact call 2 times in a row and nothing changed. Do something different.` (`guard.ts:165`) |
| Short cycle | `Blocked: you are repeating the same N steps in a loop. Do something different.` (`guard.ts:178`) |
| Blocked three times | `Stopped: blocked 3 times for repeating the same steps.` (run ends, `guard.ts:142`) |
| Call limit | `Stopped: the limit of N tool calls was reached.` (`guard.ts:128`); the session adds a chat note "Stopped after N tool calls. Tell the agent how to continue." (`session.ts:1022`) |
| Same check result 3 times | `Same result 3 times. Your edits are not fixing it. Read the whole file, then rewrite it completely with write_file.` (`guard.ts:79`) |
| Same simulation failure fingerprint 3 times | `Same failure N times across M edits: <check> ... Do not rewrite the design again. Look at the waveform ...` (`guard.ts:96`) |
| Same edit refusal repeated | `Refused N times for the same reason ...` then `Stopped: <tool> on <path> was refused N times for the same reason (...)` (`guard.ts` `noteDenial`) |

A guard block does not execute the tool and writes a `guard` trace event (`session.ts:728-731`).

### 4.5 HTTP API (`src/server/http.ts`)

`createAppServer(engine, options)` (`http.ts`, function after line 90) builds a Node `http` server. `route()` (`http.ts:297`) first calls `checkSafety` (Host and Origin checks, section 19), then plug-in `extraRoutes`, then the built-in routes below. Anything under `/api/` that matches nothing returns 404 "Unknown route." (`http.ts:1358`). Anything else is served from `webDir` as static files.

Main routes (all JSON unless stated):

| Route | Methods | Purpose |
|---|---|---|
| `/api/config` | GET | App config: agents, servers, commands, flags (`guides`). |
| `/api/config/servers/<id>/models` | GET | Live model list for a server (`http.ts:543`). |
| `/api/sessions` | GET, POST | List sessions for a folder; create a session (validates `responseLanguage`). |
| `/api/sessions/<id>` | GET, PUT, DELETE | Read, rename, delete (DELETE refuses a busy session: "Stop this session before deleting it."). |
| `/api/sessions/<id>/events` | GET (SSE) | Live event stream (`streamEvents`, `src/server/sse.ts`). |
| `/api/sessions/<id>/{message,stop,resolve,answer,ask-first,yolo,compact,mode,effort,restore,propose-skill}` | POST | Chat control. The regex is at `http.ts:1024`. |
| `/api/sessions/<id>/{checkpoints,restore-preview}` | GET | Checkpoint list and restore preview. |
| `/api/agents`, `/api/agents/<id>` and sub-routes | GET, PUT, POST, DELETE | Agents screen: details, save, skills, MCP, create/delete (`http.ts:323-466`). |
| `/api/traces` | GET | List and read traces (`src/traces.ts`). |
| `/api/mcp-servers` | GET, POST... | Shared MCP library. |
| `/api/cloud/settings` | GET, PUT | Cloud helper settings. |
| `/api/tree`, `/api/tree/events`, `/api/file`, `/api/file/{raw,create,rename,delete}` | various | File explorer and editor. |
| `/api/search`, `/api/repo-map`, `/api/regmap`, `/api/wave`, `/api/plots/png` | | Search, repo map, register map, waveform data, PNG export. |
| `/api/git/status`, `/api/git/diff`, `/api/try-both` | | Git view and Try on both. |
| `/api/gtkwave`, `/api/wireshark` | GET, POST | Launch external viewers if configured. |
| `/api/project-commands`, `/api/starters`, `/api/starters/apply` | | `project.json` commands and project scaffolding. |
| `/api/terminal`, `/api/pty`, `/api/pty/<id>/...` | | Terminal shells (PTY) and one-shot commands. |
| `/api/notes`, `/api/notes/archive`, `/api/notes/draft` | | Project notes dialog. |
| `/api/workflows`, `/api/workflow-starters`, `/api/workflows/draft` | | Workflow lists and AI drafting. |
| `/api/runs`, `/api/runs/<id>`, `/api/runs/<id>/{events,resume,stop,answer}`, `/api/runs/<id>/observations`, `/api/factory/metrics` | | Workflow and factory runs. |

Workflow ids must match `^[a-z0-9][a-z0-9_-]{0,63}$` (`http.ts:~77`). Session ids must match `^[a-z0-9_-]+$` and the session folder may not be a symlink (`http.ts` `directory()`).

---

## 5. Model layer (`src/model.ts`)

### 5.1 Server profile

`ServerConfig` (`src/model.ts:17`) is one entry under `servers` in config:

| Field | Meaning |
|---|---|
| `baseUrl` | OpenAI-compatible base, for example `http://localhost:1234/v1`. The client posts to `<baseUrl>/chat/completions` (`model.ts` in `createStreamFn`). |
| `model` | Exact model id. The UI can override it from the live `/v1/models` list. |
| `temperature` | Sent only when set; otherwise the server default applies. |
| `apiKey` | Sent as `Authorization: Bearer ...` when set. |
| `maxTokens` | Reply cap, sent as `max_tokens` (`replyTokenLimit`, `model.ts:75`). Unset means no cap, with one exception: loopback Ollama on port 11434 gets `LOCAL_OLLAMA_REPLY_CAP = 4096` (`model.ts:72`). |
| `contextTokens` | The prompt budget the harness trims to. Default `DEFAULT_CONTEXT_TOKENS = 32768` for trimming (`src/context.ts:6`). If unset, `withLoadedContext` asks LM Studio for the loaded context. `makeModel` passes `contextTokens ?? 65536` as pi's `contextWindow` (`model.ts:82`), but pi's own trimming is not what limits the prompt; `transformContext` is. |
| `seconds` | Used as the timeout of the compaction and session-summary calls (`context.ts:144,189`, default 120) and as the default time limit of a workflow step on that server (`engine.ts:505`). Not a per-request network timeout for chat. |
| `extra` | Object merged into every request body. This is where `reasoning_effort` lives. |
| `think` | `false` adds `think: false` to the body (Ollama-style reasoning off) (`model.ts` body building). |
| `nativeTools` | `true` always sends a `tools` array; `false` never; unset: only when the model id matches `/gpt-oss\|qwen3-coder/i` (`nativeToolList`, `model.ts:391`). |
| `draftModel`, `lmStudio` | LM Studio speculative decoding. The draft model is sent only after a one-time compatibility probe (`src/speculative.ts`). |
| `timeScale` | Multiplies workflow and factory time budgets (`src/index.ts:73`, `factory/supervisor.ts:98`). |

### 5.2 The request

For each model call `createStreamFn` (`model.ts:410`) builds `{...server.extra, think?, max_tokens?, model, messages, stream: true, stream_options: {include_usage: true}}`, plus `temperature`, `tools` (native mode) and `draft_model` when applicable. `toChatMessages` (`model.ts:116`) flattens pi messages to `system|user|assistant` text. Earlier tool calls are replayed as `@tool` blocks (`renderCall`) and tool results as `@result <name> ok|error` blocks (`renderResult`), so the transcript always shows the model its own protocol. Reasoning text is kept for display only and is never sent back (`model.ts` comment before `content.push({type: "thinking"...`).

There is no stop sequence by design: on a thinking model it cut the thinking and left an empty reply (comment in `createStreamFn`). Text after `@end` is ignored by the parser instead.

Requests use `longFetch` (`src/long-fetch.ts`), a `node:http` based fetch with no header timeout, so a queued request on a busy shared server does not fail at Node fetch's 300 s limit. The only deadline is the caller's `AbortSignal` (Stop button, agent `maxSeconds`).

### 5.3 The text `@tool` protocol (`src/protocol.ts`)

The system prompt (built by `renderToolHelp`, `protocol.ts:164`) tells the model to reply with exactly one block:

```
@tool write_file
path: rtl/counter.sv
---
module counter(...);
endmodule
@end
```

Rules from `parseReply` (`protocol.ts:62`):

- A line that is `@tool`, optionally followed by a name (with an optional colon: `@tool: name`), starts a call (`isToolLine`, `protocol.ts:34`). Text before it is returned as `notes`. No such line means a `final` answer.
- Arguments are `key: value` lines. Keys must be letters, digits, underscore. Blank lines are skipped.
- A line `---` starts the body. The body runs to a line starting with `@end`, and is delivered to the tool as `args.content`. A body wrapped in one code fence is unwrapped; a trailing `---` is dropped (`cleanBody`, `protocol.ts:41`).
- An `@end` right after the arguments with no `---` also ends the call (text after `@end`, even `@endHere is...`, is ignored; gpt-oss does this).

Repairs for small-model mistakes, all in `parseReply`:

- Missing colon on a one-word value: `path sim/tb.sv` is read as `path: sim/tb.sv` (`protocol.ts:~100`).
- Body without a `---` line: when an `@end` follows and the last argument key is one of `text, content, code, body, file` (`BODY_KEYS`, `protocol.ts:60`), the following lines become the body.
- A multi-line quoted `command:` value: while the value leaves a quote open (`openQuote`, `protocol.ts:198`) the next lines are appended, until a line beginning `@end`.
- Non-word tool name or key gives a `malformed` result with a specific problem: `The @tool line has no tool name.`, `"x" is not a valid tool name ...`, `Line "..." is not "key: value".` (`protocol.ts:75-125`). The model sees these inside `invalid_call` results.

A call is then validated against the actual tool by `checkCall` (`model.ts:152`), which checks required arguments and number types. A bad call becomes a call to the internal `invalid_call` tool (`INVALID_CALL`, `protocol.ts:4`) whose text is `<problem>` plus the exact skeleton for that tool (`agent.ts:268`).

Only one tool runs per reply. Extra `@tool` blocks in the same reply are not run and the model is told "Not run: ... (more than one tool call in one reply). Only the first call ran." (`model.ts` near line 610).

Other reply conditions in `createStreamFn` (each turns into an `invalid_call` with a message, so the loop continues instead of ending silently):

| Condition | Message to the model |
|---|---|
| Empty text | `Your reply was empty. Reply with one tool call, or with a short summary if you are finished.` |
| Reply cut by the length limit in a native call | `Your <tool> call was cut off by the reply length limit, so it was not run. Send it again with less text, or split it into smaller steps.` |
| Server says `finish_reason: tool_calls` but nothing came through | `Your tool call did not come through. Write it as an @tool block, as in the examples.` |

### 5.4 Native tool calls

Two things are distinct. First, a model may reply in its own call format even though it was asked for `@tool`. `recoverNativeCall` (`src/native-calls.ts:111`) detects and converts: the server's `tool_calls` field, Hermes/Qwen `<tool_call>{json}`, Qwen3-Coder XML, Mistral `[TOOL_CALLS]`, Llama `<|python_tag|>` or bare JSON, DeepSeek tokens, gpt-oss Harmony text (`NativeSource`, `native-calls.ts:10`; `src/harmony.ts`). A call written only in the reasoning is used when the visible reply is empty. The conversion is `nativeCallText` (`model.ts:365`): string arguments containing a newline, or named `content|text|body`, become the `---` body.

Second, `nativeTools` mode sends a real `tools` array (`nativeToolList`, `model.ts:391`) because gpt-oss and Qwen3-Coder only emit parseable calls on LM Studio when tools are listed (comment above the function). The reply's call is converted to an `@tool` block and everything downstream is identical.

### 5.5 Streaming and cancel

`readReply` (`model.ts:216`) reads the server-sent stream, accumulating `text`, `reasoning` (fields such as `reasoning_content`/`reasoning`), `usage`, `finish_reason`, native call deltas, and calls `onDelta("thinking"|"text", delta)` for live display. Cancel: the `AbortSignal` from the agent is passed to `fetch`; on abort `fail("aborted", "Stopped.")` is emitted. On local Ollama (loopback 11434) in text-protocol mode a `stopAfterTool` callback stops reading as soon as a complete, valid `@tool ... @end` block has arrived, marking `generationStopped: "complete_tool"` and estimating usage (`model.ts:~534-554`).

### 5.6 Retries: what exists and what does not

Exists:

- A 500 response from Ollama whose body matches `TOOL_PARSE_ERROR` (`/in tool call|in call to tool|expected '[^']*' prefix/`, `model.ts:74`) is retried up to `MAX_PARSE_RETRIES = 2` times, each with a user reminder appended (`model.ts:~505-530`). After that the error text is "The local model produced a tool call the server could not parse. Send your message again."
- Invalid or empty replies are retried by the loop as normal turns via `invalid_call` (counts `invalidRetries` in `RunResult`).
- Compaction failure falls back to trimming.

Does not exist: there is no retry when the HTTP request fails or the stream drops. A network error becomes `Could not reach the model server at <baseUrl>: <message>` and a `model_error` trace event, and the run ends with an error (`model.ts` catch block). A non-OK status becomes `Model server answered <status>: <first 500 chars>`. The user resends.

### 5.7 Reasoning effort

Per server: `servers.<id>.extra.reasoning_effort` (for example `"high"` for gpt-oss, `"none"` in `local-fast`, `config.json`). Per session: `SessionOptions.effort` (`low|medium|high|xhigh`, `REASONING_EFFORTS` in `src/shared/api.ts:141`). The session wraps the server with `withEffort` (`session.ts:386`), which overwrites `extra.reasoning_effort`. `POST /api/sessions/<id>/effort` with a value sets it; `null` clears the override (`http.ts:1092-1099`; validation message "Reasoning effort must be low, medium, high or xhigh"). The UI is `EffortSelect` (`web/src/work/EffortSelect.tsx`), options Default/Low/Medium/High/XHigh, wired at `web/src/work/WorkScreen.tsx:1034`. "Default" sends nothing extra. Note the UI list has no `none`; `none` can only come from config. After escalation the override is ignored (`session.ts:1088`). Whether the server honours the field depends on the server (`docs/server.md` says LM Studio may ignore `reasoning_effort`).

---

## 6. Tools

### 6.1 Defining a tool

A tool is a `ToolSpec` (`src/types.ts:91`):

```ts
interface ToolSpec {
  name: string;                 // letters, digits, underscore
  summary: string;              // one line, shown to the model
  args: ArgSpec[];              // { name, type: "string"|"number", required, help }
  body?: { help: string };      // present when the tool takes text after "---"; arrives as args.content
  run(args, ctx: ToolContext): Promise<ToolOutput>;
}
interface ToolOutput { ok: boolean; text: string; netResult?; plotData?; simOutcome?; buildEvidence? }
```

`ToolContext` (`types.ts:62`) gives `workspace` (absolute project folder), `exec` (an injectable process runner, so tests can fake it), `commands` (compile/simulate templates), `signal`, `onQuestion`, `errorLibrary`, `editViews`, `specTexts`, `recordInputs`, `notesLimit`. Session-only extras (`protect`, `factoryOutputs`, `hostManager`, `vivadoRoot`, ...) are added by the caller. `text` is what the model sees, so keep it short: it costs context.

### 6.2 Registry

`ALL_TOOLS` (`src/tools/index.ts:31`) is the array of built-ins: `readFile, writeFile, replaceLines, editText, searchCode, runShell, runPython, vivadoBuild, vivadoJob, vivadoReport, compile, runSim, cocotbSim, askUser, tbSkeleton, tbChecks, traceDrivers, ...CALC_TOOLS, csvSummary, csvPlot, ...waveTools, regmapTool, ...ipTools(), ...hostTools, ...netTools`. `pickTools(names, vivadoRoot)` (`index.ts:33`) resolves an agent's tool names and throws `Unknown tool: <name>` for an unknown one. When a Vivado root is configured, the IP tools are rebuilt from it.

Tools that are not in `ALL_TOOLS` are added by `loadAgent` or the session because they need runtime inputs: `use_skill`, `ask_agent`, `ask_cloud`, `repo_map`, `run_workflow`, `propose_workflow`, `update_notes`, research tools (built from connector config), project command tools and MCP tools (`agent.ts:330-385`; `session.ts:253-318`).

### 6.3 Tool table

"Edits" means it can change project files or run side-effecting processes. Plan mode keeps only the "read-only" ones from `READ_ONLY_TOOLS` (`session.ts:110`).

| Tool | Purpose | Edits? | File |
|---|---|---|---|
| `read_file` | Read lines with numbers; at most 200 lines per call (`MAX_LINES`); also records what the model has seen for stale-edit checks | read-only | `src/tools/read_file.ts` |
| `write_file` | Create or replace a whole file | edits | `src/tools/write_file.ts` |
| `replace_lines` | Replace lines `from..to`; reindents flush-left bodies; stale-view check | edits | `src/tools/replace_lines.ts` |
| `edit_text` | Find exact text and replace it (body: old, `=======`, new); whitespace-tolerant fallback | edits | `src/tools/edit_text.ts` |
| `search_code` | Regex or literal search; max 50 matches, 5000 files, 10 s, 1 MB per file | read-only | `src/tools/search_code.ts` |
| `repo_map` | Compact map of files, modules, ports, functions; token cap 1500 | read-only | `src/repo-map.ts` |
| `run_shell` | Run a command (body may be a multi-line script) in the project folder | edits (arbitrary) | `src/tools/run_shell.ts` |
| `run_python` | Run a Python script (`AGENT_BENCH_PYTHON` or discovery); 120 s default, 1800 s max | edits (arbitrary) | `src/tools/run_python.ts` |
| `compile` | Compile Verilog files with the configured `commands.compile` and report errors | runs a process | `src/tools/compile.ts` |
| `run_sim` | Compile with testbench, run `commands.simulate`, count PASS lines; 120 s timeout | runs a process | `src/tools/run_sim.ts` |
| `cocotb_sim` | Run a cocotb testbench with Icarus | runs a process | `src/tools/cocotb_sim.ts` |
| `tb_skeleton` | Create a testbench skeleton with clock, reset and check helpers | edits | `src/tools/tb_skeleton.ts` |
| `tb_checks` | Fill the marked stimulus/check section of a skeleton | edits | `src/tools/tb_checks.ts` |
| `trace_drivers` | Trace assignments backward from a signal, best effort | read-only | `src/tools/trace_drivers.ts`, `src/rtl/trace-drivers.ts` |
| `wave_signals`, `wave_window`, `wave_find`, `wave_diff` | Inspect a VCD: signal list, change window, first time a condition holds, compare with golden CSV | read-only | `src/wave/tools.ts` |
| `calc_fixed`, `calc_cordic`, `calc_crc`, `calc_numbers`, `calc_sizing`, `calc_float`, `golden_compare` | Numeric helpers (fixed point, CORDIC, CRC with generated HDL, base/two's complement, FPGA sizing, float formats, CSV tolerance compare) | read-only | `src/tools/calc.ts`, `src/calc/` |
| `csv_summary`, `csv_plot` | Summarise or plot project CSV; plot returns a chart card | read-only | `src/tools/csv.ts` |
| `regmap_generate` | Generate AXI4-Lite register block, C header, PYNQ driver, table | edits | `src/regmap/generate.ts` |
| `ip_search`, `ip_pins`, `ip_params` | Look up installed Vivado IP catalog entries | read-only | `src/tools/ip/tools.ts` |
| `vivado_build` | Synthesize/implement/bitstream with Vivado in batch from any folder, optional `background: true` | runs Vivado | `src/tools/vivado_build.ts` |
| `vivado_job` | `status`, `list`, `cancel` for background builds | cancel only | `src/tools/vivado_job.ts` |
| `vivado_report` | Compact summary of build reports (summary, utilization, timing, clocks, paths, power, drc) plus signoff | read-only | `src/tools/vivado_report.ts` |
| `ask_user` | Ask the user one question; returns the answer or a no-one-can-answer message | read-only | `src/tools/ask_user.ts` |
| `update_notes` | Replace `.agentbench/NOTES.md` | edits | `src/tools/update_notes.ts` |
| `use_skill` | Read a skill's text | read-only | `src/skills.ts:121` |
| `ask_agent` | Delegate to a subagent | edits (delegation) | `src/subagent.ts:22` |
| `ask_cloud` | Redacted question to Copilot CLI, Gemini or GitHub Models; off by default | external | `src/cloud/tool.ts` |
| `web_search` | SearXNG search, up to 5 hits, 10 s timeout | network | `src/tools/research/searxng.ts` |
| `web_fetch` | Fetch one page as readable text, default 4000 chars; refuses local/private hosts unless `allowLocal` | network | `src/tools/research/web-fetch.ts` |
| `knowledge_search` | Query configured knowledge sources (RAG, n8n, Learning Harness) | network | `src/tools/research/knowledge.ts` |
| `host_run`, `host_start`, `host_logs`, `host_send`, `host_wait`, `host_stop`, `host_fetch` | Remote or local host commands with a safety classifier | edits | `src/tools/hosts/tools.ts` |
| `net_iperf`, `net_counters`, `net_capture`, `net_latency` | Network measurements (remote); `net_expect` is local | remote | `src/tools/net/*.ts` |
| `net_expect` | Compare measured results to rules | read-only | `src/tools/net/expect.ts` |
| `run_workflow`, `propose_workflow` | Run a saved workflow; draft a workflow for the user to review | run / read-only | `src/session.ts:259-313` |
| project command tools | Zero-argument tools made from `project.json` `agentTools` | runs a process | `src/project-tools.ts` |
| MCP tools | Tools of attached MCP servers | external | `src/mcp.ts:190` |

### 6.4 The edit pipeline

Order of checks for an edit tool call in a chat session:

1. Model reply parsed and validated (`checkCall`).
2. `beforeToolCall` (`session.ts:722`): plan-mode gate, `LoopGuard.check`, then `protectedRefusal` and `smallFileRefusal`.
3. Approval card from `planFileChanges` (`src/tools/file_changes.ts:26`), which computes the would-be file without writing. `FILE_EDIT_TOOLS` (`file_changes.ts:12`) is `write_file, replace_lines, edit_text, update_notes, tb_checks, tb_skeleton`.
4. Checkpoint: `recordFileBeforeWrite` for every file the call will write; a snapshot (`snapshotFiles`) so the session later knows which files really changed (`changedSince`).
5. The tool runs. Inside the tool: `resolveInWorkspace` (confinement), `protectedRefusal` again, `omittedContentRefusal` (refuses a placeholder such as the omitted-content marker that `trimContext` puts into old messages, so the model cannot save the placeholder over a real file), then the tool-specific logic.
6. `afterToolCall`: optional compile after edit, and simulation failure diagnostics.

Specifics:

- **`edit_text`** (`edit_text.ts`): the body is old text, then a line of five or more `=` (`SEPARATOR = "======="`, regex `/^={5,}$/`), then new text; a leading `<<<<<` and trailing `>>>>>` merge-marker line are dropped. It also accepts `old_text`/`new_text` arguments. Exact match first; if the text appears more than once it refuses unless `replace_all: true`. With no exact match it tries a line-by-line match ignoring leading/trailing whitespace, and accepts it only if unique ("Note: no exact match; matched one place ignoring..."). The result echoes the changed region with two lines of context (cap 40 lines) so the model sees the new line numbers. CRLF files keep CRLF.
- **`replace_lines`**: `reindent` (`replace_lines.ts:93`) adds the replaced block's indentation to a new block that starts flush left. The stale-view check (`src/tools/edit_view.ts`) tracks, per file, which line ranges the model has seen since its first `replace_lines` in the run (`EditView`, `recordEdit`, `recordRead`, `staleRefusal`). A second `replace_lines` on lines that moved but were not re-read is refused with "Not applied: an earlier edit in this run changed <file>, so lines a-b may no longer be the lines you meant. ... Read the file again ...". An identical repeat is refused too ("... the same replace_lines call as your last one ... it already took effect"). `write_file` clears the file's view. Other refusals: `from`/`to` past the end, `from` after `to`, the file is a folder.
- **`write_file`**: requires a `---` body ("write_file needs the file contents after a --- line."), collapses trailing blank lines to one newline.
- **Verilog autofix** (`src/tools/autofix.ts`): on `.v/.sv/.vh/.svh` writes, a sized constant with a minus sign inside it, like `8'd-1`, is rewritten to `-8'd1` (outside comments and strings), and the result carries "Fixed N constant(s): ...".
- **HDL structure check** (`src/tools/hdl_check.ts`): `checkHdlStructure` finds text outside any module, unmatched `endmodule`, unclosed modules and mismatched ends. `hdlContentRefusal` applies it only to a factory-owned complete HDL output (`isCompleteHdlOutput`: `.v/.sv` listed in `ctx.factoryOutputs`). In an ordinary chat it does not run.
- **Protected files** (`src/tools/edit_policy.ts:29`, `protectedRefusal`): for `write_file`, `replace_lines`, `edit_text`: a path listed in `protect` (file or trailing-slash folder) gives "`<rel>` is given and must not be changed." and, if it is a testbench (`tb/`, `tb_*`, `*_tb.*`), adds "Fix the design instead, and run run_sim with this file."; a factory step refuses undeclared outputs ("Factory step cannot edit undeclared output ..."); when the task does not ask for a testbench (`taskWantsTestbench`), writing a file that `looksLikeTestbench` is refused with `NO_TESTBENCH`. `protect` is set by workflow steps and by the create-session request (`CreateSessionRequest.protect`).
- **Small-file rule** (`smallFileRefusal`, `edit_policy.ts:48`): if `agent.json` sets `smallFileLines`, `replace_lines` on a small HDL file is refused with "has N lines. For a file this small, read it and rewrite the whole file with write_file."
- **Edit policy** (`EditPolicy = "rewrite"|"minimal"`, `edit_policy.ts:61`): `resolveEditPolicy` falls back to `rewrite` when `replace_lines` is unavailable. It controls which `[policy: ...]` prompt lines apply (the `fpga` prompt has both variants).
- **Compile after edit** (`src/tools/edit_compile.ts`, `compileAfterEdit`; enabled by `compileAfterEditEnabled`, `src/tools/compile_settings.ts`): when on (the explicit setting; default only for the `fpga` agent when the global switch is true, and always for factory steps owning HDL), each successful HDL edit triggers a compile of the project's design files (testbench files skipped by `looksLikeTestbench`, max 200 files, skip dirs like `.git`, `node_modules`, `runs`) and appends the result to the tool text. Statuses: `passed|failed|incomplete|unavailable|skipped`.
- **File-change approval cards**: the `proposal` session event (`src/shared/api.ts`) carries `path`, `kind: "edit"|"command"`, a line diff and `isNew`; the UI shows Accept/Skip. Afterwards `changed` records whether the file really changed.

### 6.5 `run_shell`

`src/tools/run_shell.ts`. Arguments: `command`, `seconds` (default 120). Body: optional multi-line script; `shellCommandText` joins the command line and body with a newline, so heredocs and scripts work. No command and no body returns "Give a command to run." Execution uses `runShellCommand` (`src/tools/exec.ts:92`) with `spawnShell` (`exec.ts:7`): on Windows `cmd.exe /d /s /c "<command>"`, elsewhere `/bin/sh -c`. Output is stdout plus stderr, the last 80 lines (`MAX_LINES`), with "(showing the last 80 of N lines)" and `Exit code: N` or `Timed out after N s.` as the header. If the command and output look like Vivado/Xilinx work and the digest switch is on, `digestXilinxLog` (`src/tools/xilinx_digest.ts`) replaces the output with a short digest and saves the full log under `.agentbench/logs/`. In chat it is gated by ask-first as a "Run command" card.

### 6.6 Research tools

- `web_search` (`src/tools/research/searxng.ts`): GET `<url>/search?q=...&format=json`, 10 s timeout, up to `MAX_RESEARCH_HITS = 5`, snippets clipped to 500 chars. Errors: "SearXNG did not answer in 10 s.", "SearXNG request failed: ...", "SearXNG returned HTTP <n>.", "SearXNG returned invalid JSON." A SearXNG instance with the JSON format disabled answers 403, which appears as `SearXNG returned HTTP 403.`
- `web_fetch` (`web-fetch.ts`): returns readable text clipped to `maxChars` (default 4000). Without `allowLocal: true` it refuses localhost, `*.localhost`, `*.local` and private addresses: `Refused local or private address "<host>".`
- `knowledge_search` (`knowledge.ts`): POST/GET to each enabled source using `queryField`, `resultsPath`, `textField` mapping; header values may be `"$ENV:NAME"` and are resolved from the environment by `resolveConnectorHeaders` (`config.ts:138`), failing with "Missing environment variable NAME for connector header ...". Learning Harness (`learnHarness`) is a second source type.
- Which research tools exist in a run: `buildResearchTools` (`research/index.ts:25`) builds only those whose connector is enabled and, in `loadAgent`, only those named in the agent's tool list (`agent.ts:~345`).
- Skill: the shipped `general` and `fpga` agents list `web_search` and `web_fetch`. See section 9 for a config mismatch that may leave them unavailable.

### 6.7 Vivado tools

`vivado_build` (`vivado_build.ts:266`): arguments `top`, `part`, `sources`, optional `xdc`, `stage` (`synth` default, `impl`, `bitstream`), `seconds`, `background`. Validation messages are specific, for example `"x" is not a valid Verilog module name.`, `"x" is not a Xilinx part name such as xcku5p-ffvb676-2-e.`, `stage bitstream needs an xdc with clocks and pin locations ...`, `Give the HDL source files in sources.` It generates a Tcl file (`generateVivadoBuildTcl`, `vivado_build.ts:25`) from validated arguments only, copies the sources to an immutable per-attempt folder so edits during the build do not change it, and writes under `runs/vivado_build/<top>/attempts/<n>/` (`build.tcl`, `vivado.log`, `vivado.jou`, `.rpt` files, `build.json`; the latest attempt is mirrored one level up). Vivado location (`findVivado`, `vivado_build.ts:129`): environment `AGENT_BENCH_VIVADO` or `FACTORY_VIVADO`, then `vivado.root` from config (`<root>/bin/vivado` or `<root>/Vivado/bin/vivado`), then `PATH`. If missing: `Vivado not found; put vivado on PATH or set AGENT_BENCH_VIVADO`. The IP tools use a different discovery (`findVivadoRoot`, `src/tools/ip/discovery.ts:38`): configured root, `XILINX_VIVADO`, `PATH`, then the newest version under `C:/AMDDesignTools`, `C:/Xilinx`, `/tools/Xilinx`, `/opt/Xilinx`. On Linux the desktop app also adds the newest `/tools/Xilinx|/opt/Xilinx|/opt/xilinx/<ver>/Vivado/bin` to `PATH` for apps started from a menu (`desktop/icarus-path.mjs`, `withLinuxToolPaths`).

Background jobs: `background: true` returns "Started background job <id> (attempt n, stage s, up to N s). Follow it with vivado_job." The job record is `job.json` beside `build.json` (`vivado_job.ts`; state `queued|running|...`). `vivado_job` actions `status`, `list`, `cancel`. A job left running by an earlier app instance is shown as interrupted at startup (`recoverJobs` in `startServer`). The session polls build progress (`refreshBuildProgress`) and shows it in the UI only; progress is never fed to the model as evidence (`ToolContext.onBuildProgress` comment, `types.ts:63`).

`vivado_report` reads the attempt's reports and, for implementation kinds, computes a signoff (section 8).

### 6.8 MCP (`src/mcp.ts`)

`parseMcpJson` (`mcp.ts:42`) accepts the Claude format (`mcpServers`) or VS Code format (`servers`). `connectMcp` (`mcp.ts:190`) starts stdio servers (`StdioClientTransport`) or connects to streamable HTTP URLs (`isHttpMcpUrl`), and turns each remote tool into a `ToolSpec`. Names are cleaned to lowercase `[a-z0-9_]`, max 24 chars (`cleanServerName`); `reservedNames` prevents clashing with built-ins. Per-agent entries are either a full server or `{ "use": "<name>", enabled, tools? }` referring to the shared library `mcpServers` (`AgentMcpEntry`, `config.ts:68`; `resolveAgentMcpEntries`, `config.ts:419`). Secrets are stored per agent in `config.local.json` under `mcpEnv` (`saveMcpEnv`, `config.ts:403`) and resolved by `resolveMcpServersEnv`. Connection problems are written as trace notes and the run continues without those tools. In a chat session the MCP connection closes with the session (`closeOnExit`).

### 6.9 Remote hosts (`src/tools/hosts/`)

`hosts` in config maps a name to `{ ssh?, role?, allow? }` (`HostConfig`, `config.ts:72`). `host_*` tools run on the host through ssh (or locally when no `ssh`). `classifyHostCommand` (`src/tools/hosts/safety.ts`) returns `allow`, `ask` or `deny`: always allowed binaries (`iperf3, ping, sockperf, tcpdump, tshark, cat, ls, ps, uptime, nproc, free`), always refused (`reboot, shutdown, poweroff, halt`), PCI `reset`/`remove` writes refused, `ip` modify actions and unknown commands ask. `HostManager` tracks started processes and `stopAll` runs when the session closes (`session.ts` `close()`).

---

## 7. Agents, skills, workflows, subagents

### 7.1 `agent.json`

Type `AgentFile` (`src/agent.ts:52`). Fields:

| Key | Meaning |
|---|---|
| `name` | Display name. |
| `tools` | Tool names from `ALL_TOOLS` plus late tools. Unknown names throw `Unknown tool: <name>` when the agent loads. |
| `chatTools` | Extra tools added only in chat sessions (not in workflow steps). Example: the `fpga` agent adds `run_shell`, `vivado_build`, `vivado_job`, `vivado_report` for chat. |
| `subagents`, `chatSubagents` | Agent ids reachable through `ask_agent` (always, or chat only). Depth 0 only. |
| `skills` | Names of skills to enable. If absent, every skill in `agents/<id>/skills/` is enabled; if present, only those (`agentSkillEnabled`, `skills.ts:111`). |
| `maxTurns` | Tool-call limit for `LoopGuard` (default 40). |
| `maxSeconds` | Time limit; aborts the run ("Ended: time (limit N s)"). |
| `maxQuestions` | Cap on `ask_user` questions. |
| `smallFileLines` | Reject `replace_lines` on HDL files at most this many lines. |
| `trimContext` | `false` disables trim/fit/compaction. |
| `escalate` | Ordered server names to fall back to. |
| `ipPins`, `compileAfterEdit` | Per-agent defaults for those switches. |
| `mcp` | MCP server entries (full or `{use}`). |

`prompt.md` is the system prompt body. `agents/<id>/prompt.md` is plain Markdown; lines may start with markers (below).

### 7.2 Prompt markers

`applyToolMarkers` (`agent.ts:304`) keeps a line only when its markers hold: `[needs: a, b]` (all tools present), `[without: a, b]` (none present), `[policy: rewrite]` or `[policy: minimal]` (effective edit policy). The markers are stripped. Unmarked lines always pass. Example from `agents/fpga/prompt.md`: `[needs: run_sim] A testbench that is given is the judge: never edit or replace it.` and the opposite `[without: run_sim]` line. The same markers apply to the text of always-on skills. If the prompt mentions a tool the run does not have, on a line with no marker, `loadAgent` adds a note ("The agent instructions mention "<tool>", which is not available in this run. The instructions were kept as written.", `agent.ts:~370`), which appears in the trace.

### 7.3 Shipped agents

| Agent id | Name | Purpose and notable tools |
|---|---|---|
| `general` | General | Default. Reading, editing, `run_shell`, `search_code`, `repo_map`, `web_search`, `web_fetch`, `ask_user`, `ask_cloud`. 40 turns, 600 s. |
| `fpga` | FPGA agent | Verilog work: edit tools, `compile`, `run_sim`, testbench tools, calculators, wave tools, IP lookup, `regmap_generate`, `run_workflow`; chat adds `run_shell` and the three Vivado tools. Subagents `testbench`, `verifier`; chat subagent `python`. Nine enabled skills (see below). |
| `fpga-cocotb` | FPGA agent (cocotb testbenches) | Same as `fpga` plus `cocotb_sim`. |
| `testbench` | Testbench writer | `read_file`, `tb_skeleton`, `tb_checks`, `run_sim`, `calc_numbers`. Has `testbench-template` skill. |
| `verifier` | Verifier | `read_file`, `run_sim` only. |
| `python` | Python helper | `run_python`, CSV tools, `golden_compare`. |
| `surveyor` | FPGA project surveyor | `repo_map`, `read_file`, `write_file`; 25 turns, 240 s. |
| `network` | Network measurement agent | `host_*` and `net_*` tools. |
| `web-research` | Web research | `web_search`, `web_fetch`; 15 turns, 120 s. |
| `office-research` | Office knowledge research | `knowledge_search`, `read_file`. |
| `dpu`, `gpu` | DPU / GPU agents | Experimental stubs with one skill each (`dpu-deploy-flow`, `gpu-kernel-practice`). FPGA is the current focus (`README.md`). |
| `factory-rtl`, `factory-testbench` | Factory workers | Narrow tool sets for the factory pipeline; `factory-rtl` has 12 turns and 150 s. Used by workflows, not normally chosen in chat. |

The default agent in the UI is chosen by `pickAgent` (`web/src/agent-choice.ts`).

### 7.4 Skills

A skill is a Markdown file `agents/<id>/skills/<name>.md` with a front matter block that must contain exactly the headers `name`, `description`, `always` (`loadSkills`, `src/skills.ts:15`). Example (`agents/fpga/skills/debugging.md`):

```
---
name: debugging
description: Load when existing RTL compiles but behaves incorrectly, ...
always: false
---
<body>
```

Rules enforced by the loader: a file without front matter is skipped ("Skipped skill "<file>": missing front matter."); unsupported or duplicate header lines, or a missing/invalid `name`, `description`, `always` (`"true"|"false"`) skip the file with a note; the notes appear in the trace.

How skills reach the model (`loadAgent`, `agent.ts:~345-368`):

- `always: true` skills (and skills preloaded by a workflow step) are pinned: their text is appended to the system prompt after the agent prompt.
- `always: false` skills are optional: the prompt ends with "Skills you can load with use_skill:" and one line `- name: description` each, and the `use_skill` tool (`skillTool`, `skills.ts:121`) returns the skill text on request. An unknown name returns "Unknown skill. Available skills: ...".
- Global skills (repo-level `skills/`, app-data `skills/`, `~/.agents/skills`, `~/.codex/skills`, `globalSkillDirsForAgents`, `skills.ts:54`) are available by reference only when an agent lists them in `skills` (`!skill.global || agentSkillEnabled`). A local skill with the same name wins.
- `src/skill-import.ts` imports `SKILL.md` style skills from a folder or git URL (validates names with `isValidSkillName`: 1 to 64 lowercase letters, digits, dashes).

Skill learning (`src/skill-learn.ts`): after a turn, the Feed can offer "propose a skill". `POST /api/sessions/<id>/propose-skill` calls `proposeSkillFromTurn` (`skill-learn.ts:117`). It requires a walkthrough that `canProposeSkill` accepts (successfully verified, current, matching turn) and a recovered check, meaning a check tool call that failed and then passed on the same target in the turn (`extractTurnLearningContext`, `skill-learn.ts:25`). Otherwise it throws "Only a successfully verified workflow with a current recovered check can propose a skill." or "No failing check that later passed in this turn." It then sends one non-streaming chat completion to the session's server asking for JSON `{name, description, rule}`, and returns a draft. The draft is not saved automatically; `saveLearnedSkill` (`src/skill-learn.ts`) writes `~/.agents/skills/<name>.md` (`learnedSkillsDir`, shared by every agent and kept across app reinstalls) with `always: false` and removes the name from `agent.json.skills` if present (so the new skill is available) when the user accepts. Only the first 1200, 1500 and 600 characters of the failing output, the diff and the passing output are sent.

Shipped skills of the `fpga` agent: `verilog-rules`, `fixed-point`, `bus-registers`, `reset-and-state`, `debugging`, `block-design-address-map`, `vivado-batch`, `vitis-hls`, `vitis-app` (these nine are enabled by `agent.json`); the folder also contains `axi-stream-handshake`, `cdc`, `pipelining`, `plan-first`, `rfsoc-clocking`, `rfsoc-rfdc`, `signed-arithmetic`, `style-header-comment`, `style-no-comments`, `xdc-timing-closure`, which are present but not in the enable list. Enable the RFSoC set (`rfsoc-rfdc`, `rfsoc-clocking`, `xdc-timing-closure`, `cdc`) in Agents for RF Data Converter projects.

### 7.5 Workflows

A workflow is JSON (`Workflow`, `src/shared/api.ts:391`): `id`, `name`, `description`, `task`, `vars` (for `{name}` placeholders), `steps`, optional `protect`, `factory`. Step types (`WorkflowStep`, `api.ts:370`):

- `agent` step (`AgentStep`, `api.ts:236`): `agent`, `task`, optional `server`, `model`, `temperature`, `maxTurns`, `maxSeconds`, `skills`, `excludedSkills`, `excludedMcpServers`, `protect`, `tools` override, `escalate`.
- `command` step (`CommandStep`, `api.ts:280`): `command` array or `projectCommand` name from `project.json`, `expectFailure` (reproducer), `timeoutSec`, `vcd`.
- `csv-plot`, `research` and special (`judge`, `raw`) steps.
- Control: `onFail: { goTo, maxRounds, routeByOutput }` loops back to a step on failure; `parallel` groups (never two agent steps on one server at once).

`validateWorkflow` (`src/workflow.ts:116`) returns problems before a run; `createWorkflowRun` (`workflow.ts:469`) runs it; `resolveStepRange` (`workflow.ts:458`) supports running part of it. Runs are persisted atomically by `attachWorkflowRunSaver` (`src/run-store.ts:168`). In chat, an agent that lists `run_workflow` can run a saved workflow and wait for its result; `propose_workflow` drafts one (`src/workflow-draft.ts`; validated, never auto-saved). Shipped workflows live in `workflows/` (examples: `fpga-block`, `fpga-design-tb`, `fpga-factory`, `vivado-feature`, `hls-kernel`, `check-design`, `bd-update`, `retry-until-pass`, `tutorial-counter`). The Workflow guide is `docs/WORKFLOW-GUIDE.md`; the graph plan is `docs/WORKFLOW-GRAPH-PLAN.md`.

### 7.6 Subagents and `ask_agent`

`subagentTool(parentDir, ids, runner, agentsDirs)` (`src/subagent.ts:22`) builds `ask_agent` with the listed agent ids. The child runs through `runAgent` with `depth + 1` (so it cannot itself call `ask_agent`), fresh context, and the parent's remaining time. In a chat, calling it shows a "Ask agent <id>" card that waits when ask-first is on. If the task does not ask for a testbench, calling a testbench subagent is blocked (`agent.ts:588`, only in `runAgent`).

---

## 8. Verification and evidence

The principle stated in `AGENTS.md`: checks are independent of the solver. In code this means "verified" is computed from tool results the model cannot write, never from what the model says.

### 8.1 Per-turn verdict

After a turn, `buildWalkthrough` (`src/walkthrough.ts:90`) turns the turn's `step` and `proposal` events into one `walkthrough` event with no model call. It:

1. Lists changed files with line deltas, counting an edit only if its proposal was accepted and actually changed the file (`proposal.changed === false` is skipped).
2. Lists checks: a step is a check if its tool is in `CHECK_TOOLS` (`compile, lint, synth, run_sim, vivado_build, vivado_job`, `walkthrough.ts:61`), a project command tool, or a `run_shell` whose command matches `CHECK_SHELL_CALL_RE` (such as `npm test`, `pytest`). `vivado_report` is explicitly not a check.
3. Marks a check passed only on real evidence: `run_sim` uses its structured `SimOutcome` (`status === "passed"` with real PASS lines; `incomplete`, `unavailable`, `timeout` are inconclusive); Vivado steps use their `BuildEvidence` status (`pending|incomplete|stale|passed|failed`).
4. Marks a check stale (`ranBeforeLastEdit`) if a source edit came after it. The Feed shows this as the pill "ran before last edit" (`web/src/work/Feed.tsx:216`).
5. Chooses required checks: `defaultRequiredChecks` (`src/fpga/evidence.ts:101`): RTL files (`.v .sv .vh .svh .vhd`) require `compile` and `simulation`; constraint files (`.xdc .sdc`) require `implementation`. A project can override with `requiredChecks` in `project.json` (`src/project.ts`).
6. Builds `buildToolVerification` (`evidence.ts:136`): the latest result per tool/target, `inputCoverage` (compile and simulation must have used every edited HDL file; a check with unknown inputs, such as a shell command, covers nothing) and the completion gate `evaluateCompletion`.
7. `turnVerdict` (`evidence.ts:197`) yields one state: `passed` (every required kind freshly passed, nothing freshly failed, coverage complete), `failed`, `stale`, `not-run`, `incomplete` or `not-applicable` (`TurnVerdictState`, `src/shared/api.ts:523`). The Work UI (`web/src/fpga/VerificationCard.tsx`), the reminder (`verificationReminder`, `session.ts:137`) and labels derive from this single verdict.

Because the verdict depends on tool-reported structures (exit codes, PASS counts, build evidence), a model claiming "all verified" changes nothing. A testbench that prints no PASS lines gives `Simulation finished with no PASS or FAIL lines. ... nothing was verified.` and `ok: false` (`run_sim.ts`).

### 8.2 Simulation failures

`FailureDebugger` (`src/debug-failure.ts:111`) runs in `afterToolCall` after a `run_sim` in chat. `fingerprintSimFailure` (`debug-failure.ts:16`) reduces the first failing line to `{check, time, expected, observed}`. Fingerprint repeats feed `LoopGuard.noteResult`. `classifyFailure` (`debug-failure.ts:51`) says `rtl-defect`, `bench-defect` or `unknown` only from evidence (for example, running the bench against a known-good reference). `PassHistory` (`debug-failure.ts:83`) detects regressions. It can also attach a waveform window from a VCD (`waveformFailureContext`, `src/wave/failure.ts`), so the model sees the bad signal around the failure time.

The error library adds up to two confirmed hint lines under a failed check (`src/error-library/`, `libraryHints`, `MAX_HINTS`), and the simulation/compile tools have built-in hint sources (`sim_hints.ts`, `interfaceHints`).

### 8.3 Bitstream signoff

`signoff` (`src/fpga/signoff.ts:29`) returns `executed | unverified | failed | signed-off`:

- `failed` if WNS or WHS is negative, nets are unrouted or have routing errors, or DRC has errors.
- `unverified` if any required evidence is missing: no WNS/WHS, no routing counts, no DRC report, no LUT/FF rows (and BRAM/DSP when a limit is declared), or no fresh bitstream for this build (unless `requireBitstream === false`).
- `signed-off` only when every gate has proof. A finished implementation alone is never signed off (file header comment).

`signoffFromReports` (`signoff.ts:57`) is the chat entry used by `vivado_report`; `signoffFromGates` (`signoff.ts:68`) is the factory entry, requiring all four gates (`synth`, `impl`, `timing`, `bitstream`, from `src/autonomous/impl-gates.ts`) and the shared signoff on the same reports. `BuildEvidence`/`buildJobEvidence` (`src/fpga/build-evidence.ts:35`) binds a build to the input file hashes captured when it started (`captureBuildInputs`), so editing a source afterwards makes that evidence `stale`.

### 8.4 Why this is independent of the solver

- The verdict, signoff and gates are plain functions over tool output and file hashes; there is no model call in them (`walkthrough.ts`, `evidence.ts`, `signoff.ts`).
- Protected files stop the solver from editing the testbench that judges it (`protectedRefusal`), and `noTestbench` blocks writing a competing one.
- Workflow `judge` steps and evaluation judges live outside the model's reach in the eval add-on (`examples/eval/`); `AGENTS.md` forbids exposing hidden judges.
- Factory checks are frozen before a run and hashed (`src/autonomous/checks.ts` `verifyFreeze`, `gates.ts` header).

---

## 9. Configuration

### 9.1 Files and merging

`loadConfig(root, configLocal)` (`src/config.ts:261`) reads `<root>/config.json` and merges `config.local.json`:

- `servers`: merged per id, local fields overriding shared fields (`{...shared[id], ...local[id]}`).
- `commands`, `vivado`: shallow merge, local wins per key.
- `gtkwave`, `wireshark`, `draftServer`: local value if set, else shared.
- `hosts`, `cloud`, `mcpServers`, `connectors`: merged by dedicated functions (`mergeHosts`, `mergeCloud`, `mergeMcpServers`, `mergeConnectors`).
- `mcpEnv`: from local only (secrets).
- A missing `config.local.json` is normal; an unreadable or invalid one throws "config.local.json could not be read: ..." (`readLocalConfig`, `config.ts:156`).

Where `config.local.json` lives: repo root in development, `<userData>/config.local.json` in the packaged app (`appPaths`). The desktop copy of `config.json` is read only; override with the local file.

### 9.2 Top-level keys

| Key | Type | Example | Used by |
|---|---|---|---|
| `servers` | map id to `ServerConfig` | `{"local": {"baseUrl": "http://localhost:11434/v1", "model": "gemma4-e4b-ctx32768:latest", "temperature": 0.2}}` | model layer |
| `draftServer` | server id | `"mac-gptoss"` | AI workflow drafts (`src/workflow-draft.ts`) |
| `commands.compile` / `commands.simulate` | argv array with `{files}` and `{out}` | `["iverilog","-g2012","-o","{out}","{files}"]`, `["vvp","{out}"]` | `compile`, `run_sim` |
| `commands.lint` / `commands.synth` | argv array | Verilator `--lint-only -Wall {files}`; Yosys `read_verilog -sv {files}; synth; check -assert` | optional quality checks (`QualityCommands`) |
| `vivado.root` | path | `"/tools/Xilinx/2024.1/Vivado"` | `vivado_build`, IP tools, project inspection. Empty string means auto-discovery (section 6.7). |
| `gtkwave` | path | `"/usr/bin/gtkwave"` | GTKWave button (`/api/gtkwave`) |
| `wireshark` | path | | Wireshark button |
| `connectors.searxng` | `{enabled, url}` | `{"enabled": true, "url": "http://host:8080"}` | `web_search` |
| `connectors.webFetch` | `{enabled, maxChars?, allowLocal?, proxy?}` | `{"enabled": true, "maxChars": 8000}` | `web_fetch` |
| `connectors.knowledge` | list of `{name, enabled, kind:"search", url, method?, headers?, queryField?, topKField?, resultsPath?, textField?, sourceField?, answerPath?}` | | `knowledge_search`. Local entries merge by `name`; `headers` may use `"$ENV:NAME"`. |
| `connectors.learnHarness` | `{enabled, url?, headers?}` | | `knowledge_search` |
| `mcpServers` | list of `{name, command, args?, url?, env?, envKeys?, enabled?}` | | shared MCP library; attach with `{"use": "<name>"}` in `agent.json.mcp`. |
| `mcpEnv` | `agentId -> serverName -> {KEY: value}` | | per-agent MCP secrets; local only. |
| `hosts` | map name to `{ssh?, role?, allow?}` | `{"lab": {"ssh": "lab-pc"}}` | `host_*`, `net_*` |
| `cloud` | `{enabled?, provider: "copilot-cli"|"gemini"|"github-models", copilot?, gemini?, githubModels?, redaction?}` | | `ask_cloud` (`src/shared/cloud.ts`) |

Environment variables seen in code: `AGENT_BENCH_VIVADO` / `FACTORY_VIVADO` (Vivado executable), `AGENT_BENCH_PYTHON` (Python), `AGENT_BENCH_GUIDES=off` (hide guides, `guidesEnabled`, `config.ts:504`), `AGENT_BENCH_UI_LANGUAGE=ja` (packaging), `AGENT_BENCH_DATA` (bench data dir), `AGENT_BENCH_URL`, `AGENT_BENCH_TERMINAL_ID`, `AGENT_BENCH_NODE` (terminal `bench`), `AGENT_BENCH_LIBRARY_DIR` (error library in the packaged app), `AGENT_BENCH_PENDING_PHASE`, `XILINX_VIVADO`, `GEMINI_API_KEY` (named by `cloud.gemini.apiKeyEnv`). `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY` (either case) send `web_fetch` page requests through a proxy (`webFetchFromEnv`, `src/tools/research/web-fetch.ts`); a proxy saved in Settings → Connectors → Proxy for web_fetch (`connectors.webFetch.proxy`) is used first; `web_search`, knowledge search and model calls stay direct.

The shipped `config.json` turns on office web search under `connectors`: `"connectors": {"searxng": {"enabled": true, "url": "http://172.20.1.157:8080"}, "webFetch": {"enabled": true}}`. Only keys under `connectors` are read (`mergeConnectors`, `src/config.ts:117`); `test/shipped-config.test.ts` checks that both tools are enabled. A server that cannot reach the SearXNG host gets a clear tool error. To point at a different SearXNG address, use Settings → Connectors → SearXNG URL; it saves `connectors.searxng.url` in `config.local.json` (`PUT /api/connectors/searxng`, `saveSearxngUrl`), and new chat sessions use it.

### 9.3 `project.json` (per project)

Parsed by `parseProjectConfig` (`src/project.ts:~45`), located in the open project folder:

| Key | Meaning |
|---|---|
| `commands` | Map of name to a string or `{run, label?, seconds?, exitCodeOnly?, vcd?}`. Names match `^[a-z][a-z0-9_-]{0,31}$`. `seconds` default 600, max 7200. |
| `agentTools` | Command names exposed to the agent as zero-argument tools (`src/project-tools.ts`). An unknown name is an error: `project.json: agentTools lists unknown command "<name>".` |
| `cloudPolicy` | `never`, `ask` or `auto` for `ask_cloud`. |
| `requiredChecks` | Subset of `compile, lint, simulation, synthesis, implementation, timing` that must pass before an edit counts as verified. |
| `timingGoals` | Target clocks, latency and resource ceilings for the Vivado loop (`src/fpga/timing-goals.ts`). |
| `facts` | `{id, source, pattern}` entries read from project files (for example a part number). |

A broken `project.json` does not stop a session: its error is shown and project tools are skipped (`session.ts:228-231` checks `project.error`). Built-in Vivado/Vitis Tcl presets are in `src/command-presets.ts`; `src/starters/` creates a `project.json` for detected FPGA/HLS projects.

### 9.4 Agent-level and session-level configuration

Per session (stored in `session.json`, `CreateSessionRequest`, `src/shared/api.ts:144`): agent, folder, server, model, `askFirst`, `yolo`, `mode`, `effort`, `branch`, `loadNotes`, `projectContext`, `verifyAfterEdit`, `notesLimit`, `ipPins`, `compileAfterEdit`, `speculativeDecoding`, `vivadoLogDigest`, `errorLibraryHints`, `collectErrorCandidates`, `askRemote`, `escalate`, `continueFrom`, `protect`, `responseLanguage`. The UI fills most of these from the gear Settings menu (`web/src/settings.tsx`).

---

## 10. The web UI (`web/src`)

Stack: React + Vite + TypeScript, CodeMirror (editor), xterm.js (terminal) (`web/package.json`). `npm run web:build` runs `tsc --noEmit && vite build` to `web/dist/`. The UI imports types straight from `src/shared/` (for example `web/src/App.tsx:4`).

### 10.1 Structure

| Path | Role |
|---|---|
| `web/src/main.tsx`, `App.tsx` | Entry; `App` loads `/api/config`, holds the chosen agent, server, model, folder (also persisted in browser storage keys `ab.agent`, `ab.server`, `ab.folder`, `ab.view`, `ab.lab`), renders the nav and screens (`ScreenProps`, `App.tsx:20`). Screens are mounted once and hidden with `hidden`, so state survives tab switches. |
| `web/src/api.ts` | Typed `fetch` wrapper for `/api/*`. |
| `web/src/work/` | Work screen: `WorkScreen.tsx` (1171 lines, the main layout and session control), `Feed.tsx` (chat feed and cards), `SessionPicker.tsx`, `EffortSelect.tsx`, `Editor.tsx`, `BottomPanel.tsx`, `TerminalTabs.tsx`/`XtermPane.tsx`, `WaveView.tsx`, `PlotChart.tsx`, `NetResultCard.tsx`, `TryBothView.tsx`, `NotesDialog.tsx`, `RepoMapTree.tsx`, `SavedRunView.tsx`, `FileMenu.tsx`, `SearchBox.tsx`, helper `.ts` files for tabs, panels, git, safety, problems. |
| `web/src/trace/` | `TraceScreen.tsx` (170 lines) and `logic.ts`: trace list with filters (model, agent, status, session, text) and detail. Shows per-session counters "LLM calls", "Context (last)", "Tool errors" (`TraceScreen.tsx:160`). |
| `web/src/agents/` | `AgentsScreen.tsx` (508 lines): edit agents, tools, skills, MCP; `logic.ts`, `api.ts`. |
| `web/src/workflows/` | Workflows screen, canvas/graph, factory panels, tutorial. |
| `web/src/fpga/VerificationCard.tsx` | The verification card driven by `TurnVerdict`. |
| `web/src/calc/`, `web/src/guide/`, `web/src/starters/` | Calculators, Help and tours, project starter dialog. |
| `web/src/settings.tsx` | `useSettings`, `SettingsMenu` (browser storage `ab.settings`). |
| `web/src/i18n.ts`, `ja.ts`, `ja-agents.ts` | Localization. |
| `web/src/eval-plugin.ts` | Build-time glob of `examples/eval/web/plugin.tsx`; returns `null` when absent. |

### 10.2 Work screen specifics

- **Chat feed** (`Feed.tsx`): renders `SessionEvent`s: user messages, agent text with a collapsible "Thinking" block when "Show model thinking" is on (`Feed.tsx:182`), tool step cards, proposal cards with Accept/Skip, notes, usage line, and the turn walkthrough with "N model, N tools, N s, X ~tok/s" (`Feed.tsx:202`).
- **Session control** in `WorkScreen.tsx`: new session, mode toggle (Act/Plan), ask-first and YOLO switches, `EffortSelect` (line 1034), restore from checkpoints, compact, stop.
- **Session picker** (`SessionPicker.tsx`): list, rename, delete sessions of the open folder (`GET /api/sessions?folder=`).
- **Events**: `/api/sessions/<id>/events` SSE replays history then streams; `web/src/work/reduce.ts` folds events into feed items.
- **Panels**: folding and sizes persisted in storage (`panel-visibility.tsx`, `panels.ts`).

### 10.3 Internationalization

`t(text)` (`web/src/i18n.ts:12`) looks the English string up in `ja` (`web/src/ja.ts`, a flat dictionary) and returns the original if missing; never pass project content or model output to it (header comment). `uiLanguage` is read once from `?lang=` (`readUiLanguage`), `japanese` is a boolean. `agentText`/`agentName` translate display names and tool/skill descriptions of the shipped `general` and `fpga` agents using `ja-agents.ts` (display only, never sent to the model). Japanese navigation is limited by `localizedView` (work, agents, trace). New sessions in Japanese mode add `responseLanguage: "ja"` (`web/src/work/sessions.ts:57`). Tests: `web/src/i18n.test.ts`, `ja-agents.test.ts`, `test/ja-agents-coverage.test.ts`, `test/session-language.test.ts`.

---

## 11. Desktop and packaging

### 11.1 Electron app

- `desktop/main.mjs`: reads `package.json` metadata; `desktopLanguage(process.argv, metadata)` (`desktop/ui-language.mjs`) picks `ja` for `--japanese`, `en` for `--english`, else from the packaged metadata `agentBenchUiLanguage`. Sets the app name ("Agent Bench" or "Agent Bench Japanese"), single-instance lock (`claimInstance`, `desktop/startup.mjs`), adds Icarus (and on Linux Vivado) to `PATH` (`withIcarusOnPath`), starts the server, creates the window (`sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`), installs a CSP (`desktop/csp.mjs`), builds a small menu (File: Open Folder, Reload, Quit; View; Help), and mirrors selected browser-storage preferences to `preferences.json` through IPC (`desktop/preferences.mjs`, `preload.cjs`). The page URL gets `?lang=ja` through `localizedAppUrl` in Japanese mode.
- `desktop/launch.mjs` (`npm run desktop`): `ensureWebBuild` (rebuilds `web/dist` if older than `web/src`, `desktop/web-build.mjs`), then spawns the `electron` binary with the repo and any extra args (`npm run desktop -- --japanese`).
- `desktop/build-server.mjs`: esbuild bundles `appPaths` and `startServer` into `desktop/server-bundle.mjs` (packages external, `node-pty` external). With `--evals` also bundles `examples/eval/plugin.ts` to `plugin.bundle.mjs`, rewriting `import.meta.url` so files find their data in the packaged layout.
- `desktop/electron-builder.cjs` and `desktop/build-config.cjs` (`createConfig`): start from `package.json` `build`; when `AGENT_BENCH_UI_LANGUAGE=ja` change appId (`local.agentbench.japanese`), product name, artifact name and output folder (`dist-desktop-ja`); `npmRebuild` is off on Windows; `.deb` maintainer from `AGENT_BENCH_DEB_MAINTAINER` and homepage from `AGENT_BENCH_HOMEPAGE`. `desktop/electron-builder-evals.cjs` is the variant with the eval add-on files.
- Packaged resources (`package.json` `build.extraResources`): `bin`, `agents`, `workflows`, `library`, `config.json`, `web/dist` and a reduced example factory project. `node-pty` is unpacked from the asar.
- Targets: Windows NSIS; Linux AppImage and deb (`package.json` `build`).

### 11.2 Linux scripts (`scripts/linux`)

- `setup.sh`: checks Node, npm, python3, make, g++, AppImage libraries and optional tools (iverilog, Vivado, tcpdump, iperf3, copilot...), prints the `apt`/`dnf` command for what is missing, then runs `npm install`, `npm run web:install`, `npm run web:build`. `--check` only reports.
- `build-desktop.sh`: Linux only. Flags: `--japanese` (sets `AGENT_BENCH_UI_LANGUAGE=ja`, output `dist-desktop-ja`, installs `fonts-noto-cjk` / `google-noto-sans-cjk-fonts` if `fc-list :lang=ja` is empty), `--with-evals` (needs `external/verilog-eval/dataset_spec-to-rtl`; runs `desktop:dist:evals`; output names include `evals`), `--check`. Runs `npm run desktop:dist -- --linux AppImage deb`, marks the AppImage executable and prints install hints. Not combinable in any order: `--japanese` must be first (it is read as `$1` and shifted).
- `install-desktop-entry.sh`: adds a menu entry that starts the AppImage with `--no-sandbox` (an AppImage cannot carry the setuid `chrome-sandbox` helper, and Ubuntu 24.04 blocks the fallback; the `.deb` sets the helper, per the script comment).

AppImage versus deb: the AppImage is a single portable file that needs `--no-sandbox` on hardened Ubuntu; the `.deb` installs through `apt` and, per the script comment, sets the sandbox helper. I did not install either in this review. `docs/HARNESS-IMPROVEMENT-PLAN.md` and `README.md` state that Linux packaging and installed Vivado/model acceptance remain open gates.

### 11.3 The `bench` terminal shim

`bin/bench` (POSIX), `bin/bench.cmd` (Windows) and `bin/bench.mjs`. Inside the app's Terminal, `src/pty.ts` `benchEnv` puts the shim directory first on that terminal's PATH only, sets `AGENT_BENCH_URL` to the running server, and sets `AGENT_BENCH_NODE` to the app's own executable. `bin/bench` runs `node bench.mjs` if `node` exists; otherwise, if `AGENT_BENCH_NODE` is set, it runs that executable with `ELECTRON_RUN_AS_NODE=1`; otherwise it prints `bench: Node.js not found. Run bench in the Agent Bench terminal, or install Node 22.19+.` and exits 127. `bench.mjs` with a single non-flag argument (`bench .`) asks the running app to open that folder in the terminal (`POST /api/pty/<id>/open-folder`, 5 s timeout); otherwise it registers `tsx` and imports `src/bench.ts`. The README states the terminal chat is not part of the packaged app (it needs the TypeScript sources); I did not confirm what a packaged install does when `bench` is typed beyond the shim logic above.

---

## 12. Evals and the factory

### 12.1 Eval add-on (`examples/eval/`)

The core never imports it. Three seams (`docs/ARCHITECTURE.md`, "Plug-in seams"): workflow special steps (`WorkflowDeps.runSpecial`), server routes and workflow folders registered from `examples/eval/plugin.ts` by `startServer` (`registerEval`), and the web plug-in loaded with `import.meta.glob` in `web/src/eval-plugin.ts`.

Layout:

| Path | Content |
|---|---|
| `examples/eval/plugin.ts` | `registerEval`: routes, workflow dirs, job runner. `plugin.bundle.mjs` is its plain-JS bundle for packaged test builds. |
| `examples/eval/src/` | Runners and reports: `eval-run.ts`, `run-report.ts`, `results.ts`, `performance.ts` (model and hardware), `project-tasks.ts`, `dashboard-*.ts`, `trial-outcome.ts`, `timing-check.ts`, `hls-check.ts`, `edit-policy-report.ts`, `ross-*`. |
| `examples/eval/scripts/` | Shell/JS drivers: `verilog_eval.sh`, `verilog_eval_raw.sh`, `verilog_eval_report.mjs`, `eval_local.sh`, `eval_set.sh`, `check_evals.sh`, `h_task.sh`, `cold_tb.sh`, `ross_grid.sh`, `perf/`, `report/`. |
| `examples/eval/evals-external/` | VerilogEval and cold testbench setup notes. VerilogEval problems come from `external/verilog-eval` (cloned by the user). |
| `examples/eval/web/` | Evals screen components. |
| `examples/eval/workflows/`, `tasks/`, `fixtures/` | Workflows, task definitions, fixtures. |

What it evaluates: VerilogEval spec-to-RTL (156 problems: 39 `dev`, 117 `heldout`, `README.md`), RTLLM, CVDP, project tasks, and a Model and hardware performance page (warm-up, first-token latency, decode rate, prefill, concurrency). All shipped benchmarks target RTL or FPGA tasks; I found no general-coding benchmark. "Raw" means the model answers once with no harness; "harness" means tools and checks. The README reports a measured lift on Gemma 4 E4B from 42% to 55% (held-out, one run) and notes single runs vary by about 3 problems. `AGENTS.md` and `docs/GLOSSARY.md` set the split policy: tune only on dev; measure held-out without reading its failures.

Commands (from `README.md`): `bash examples/eval/scripts/verilog_eval.sh dev -n 2 -s local-fast -t 90`; raw: `bash examples/eval/scripts/verilog_eval_raw.sh dev -s local-fast`; compare: `node examples/eval/scripts/verilog_eval_report.mjs --compare <harness folder> <raw folder>`; `npm run result` (`examples/eval/src/cli-result.ts`).

### 12.2 Factory and autonomous design

High level only; the plan in `docs/HARNESS-IMPROVEMENT-PLAN.md` (A0-A7) and `docs/HYBRID-FPGA-FACTORY-PLAN.md` own the details, and much of this is under active development.

- **Factory** (`src/factory/`, workflow `factory` block in `Workflow`): a supervised loop that gives narrow worker agents (`factory-rtl`, `factory-testbench`) tight tool sets (`factoryToolSelection` in `src/factory/candidate.ts`), declared output files (`factoryOutputs`, which turn on the HDL structure check and compile-after-edit), and keeps the best passing revision (`src/factory/best.ts`, blobs by content hash, manifest replaced atomically). `supervisor.ts` tracks attempts, wall-clock budget (default 8 hours scaled by `timeScale`, `supervisor.ts:98`), and reads the trace ledger (`src/trace-ledger.ts`). Factory run routes: `/api/runs/...`, `/api/factory/metrics`.
- **Autonomous design** (`src/autonomous/`): a deterministic pipeline around the model: clean-start manifest and validation (`clean-start.ts`, termination reasons `completed|failed_gate|missing_fact|tool_unavailable|timeout|intervention|budget_exhausted|invalid_start|model_error|stopped`), requirements and board facts (`requirements.ts`, `board-facts.ts`, `fact-check*.mjs`), design plan validation (`plan.ts`, a plan never contains RTL), frozen checks (`checks.ts`), build gates (`gates.ts`, `impl-gates.ts`), packaging and clean rebuild (`package.ts`, `rebuild.ts`, `deliver.ts`), run labelling (`labels.ts`). `bin/factory-job.mjs` is a launcher used for detached jobs. Examples are under `examples/factory/` and `examples/autonomous/`. I could not confirm a single supported end-to-end command for a user; `docs/HARNESS-IMPROVEMENT-PLAN.md` tracks it and distinguishes starter completion, clean-start autonomy and hardware validation.

---

## 13. Model setup guide

All statements below come from `config.json`, `docs/server.md`, `docs/HOWTO.md` and the code comments cited.

1. Run a server. LM Studio: load a model and start the local server (default `http://localhost:1234/v1`). Ollama: `http://localhost:11434/v1`. `config.json` ships `local` and `local-fast` for Ollama (`gemma4-e4b-ctx32768:latest`), and LM Studio entries on lab IPs with `SET-THE-LM-STUDIO-MODEL-ID` placeholders.
2. Add or edit a server entry in `config.local.json` (never commit it):
   ```json
   { "servers": { "mine": { "baseUrl": "http://127.0.0.1:1234/v1", "model": "<exact id>", "temperature": 0.2 } } }
   ```
   Local fields override shared ones for the same id (`config.ts:263-266`). The UI model dropdown lists the live `/v1/models` of the selected server (`engine.ts:150`); for LM Studio only loaded models appear.
3. Context size. Set `contextTokens` to the context the model is actually loaded with. If unset, the harness asks LM Studio for the loaded context (`withLoadedContext`); otherwise it assumes 32768 for trimming. Ollama does not report this to the harness, so for Ollama use a model variant whose `num_ctx` matches (the shipped model name `gemma4-e4b-ctx32768` encodes this) and set `contextTokens` if it differs. Trim thresholds are 70% (fit) and 85% (compact) of this number, with 3 characters per token estimated (section 20).
4. Reply length. `maxTokens` caps each reply; leave unset for most local models (the comment in `model.ts:66-71` notes a small cap cost accuracy on Gemma). The 32768 values on the `mac-*` entries are for models with long reasoning. For loopback Ollama a 4096 cap is applied automatically when `maxTokens` is unset.
5. Thinking. For reasoning models, set `extra.reasoning_effort` (`"high"`, `"medium"`, `"low"`; `"none"` in `local-fast`) in the profile, or pick Low/Medium/High/XHigh per session in the chat header. `docs/HOWTO.md` advises, for gpt-oss, lowering to `"medium"` if calls go missing. For Ollama-style models `think: false` can be set on the profile. To see whether the server returned thinking, inspect `reasoning` in the `response` events of the trace (`docs/server.md`).
6. Native tools. gpt-oss and Qwen3-Coder ids get a `tools` array automatically (`/gpt-oss|qwen3-coder/i`, `model.ts:392`). Set `nativeTools: true` for another model that only emits parseable calls when tools are listed; `false` to turn it off. Gemma on Ollama uses the text protocol, and its occasional native-call 500 errors are retried (section 5.6).
7. Speculative decoding (LM Studio only): `draftModel` plus the Settings switch.
8. Long jobs. Use `seconds` on the profile for the compaction timeout and the workflow default; agent `maxSeconds` is what ends a chat turn.

Known per-model behaviours that the code handles explicitly: Gemma on Ollama (native-call parse 500s, empty reply when a stop sequence cut thinking, runaway native call with no reply cap), gpt-oss (Harmony format, running on after `@end`, lost calls when no tools listed), Qwen3-Coder (XML calls), Hermes/Qwen, Mistral, Llama and DeepSeek native formats. I did not find per-model tuning beyond this.

---

## 14. Extending the product

Always check `git status --short`, preserve unrelated changes, add a failing test first, and for any user-visible text account for Japanese (`AGENTS.md`).

### 14.1 Add a tool

1. Create `src/tools/<name>.ts` exporting a `ToolSpec` (`src/types.ts:91`). Use `resolveInWorkspace` for every path. Return short `text`. Do not throw for expected failures; return `{ok: false, text}`.
2. Register it: add the import and the entry to `ALL_TOOLS` in `src/tools/index.ts:31`. Tools that need runtime inputs (like `repo_map`) are instead appended in `loadAgent` or `createSession`, as shown in `session.ts:253-318`.
3. Decide its class: if it only reads, add it to `READ_ONLY_TOOLS` (`session.ts:110`) so plan mode allows it. If it writes project files, add it to `FILE_EDIT_TOOLS` (`src/tools/file_changes.ts:12`) and implement planning in `planFileChanges` so approval cards, checkpoints and the walkthrough work. If it is a check, add it to `CHECK_TOOLS` in `src/walkthrough.ts:61` and `isCheckTool` in `src/escalate.ts`, and return a structured outcome like `SimOutcome` so the verdict is honest.
4. List it in the `tools` array of the agents that should have it (`agents/<id>/agent.json`). If it is chat-only, use `chatTools`.
5. Mention it in the agent prompt with a marker, `[needs: <name>]`, so a run without it drops the line.
6. Tests: a unit test under `test/` using an injected `exec` (see `test/edit-text.test.ts` or `test/session.test.ts` for patterns), plus a protocol test if you changed parsing (`test/protocol.test.ts`). Japanese: add the tool summary to `web/src/ja-agents.ts` if it is one of the shipped General/FPGA agent tools; `test/ja-agents-coverage.test.ts` checks coverage.

### 14.2 Add an agent

1. Create `agents/<id>/agent.json` (`name`, `tools`, optional `maxTurns`, `maxSeconds`, `skills`, `subagents`) and `agents/<id>/prompt.md`. Folder name must match `^[A-Za-z0-9_-]+$`.
2. Optional `skills/*.md` (section 7.4).
3. For the packaged app, `agents/` is in `extraResources` already (`package.json`).
4. The Agents screen can also create one (`createAgent`, `src/agent-store.ts:268`), saved in the user-data agents folder.
5. Tests: `test/agent-store.test.ts`, `test/agent.test.ts`; a loading smoke test with `loadAgent` and an invalid-tool check.
6. Japanese: if the agent should appear with a Japanese name or description, add to `jaAgentNames` in `web/src/i18n.ts`; otherwise it keeps its English name by design.

### 14.3 Add a skill

Drop `agents/<id>/skills/<name>.md` with the three headers. If `agent.json` has a `skills` list, add the name to it, or the skill is not enabled. Keep the body short: an `always: true` skill goes into every prompt. Tests: `test/skills.test.ts`; for topic skills `test/topic-skills.test.ts`. Do not tune on held-out evals.

### 14.4 Add a config key

1. Add the field to `Config` (`src/config.ts:78`) and merge it in `loadConfig` (`config.ts:261`), choosing shared-or-local precedence deliberately; secrets belong in local-only keys (like `mcpEnv`).
2. If the UI needs it, expose it through `/api/config` (`src/server/http.ts:535`) and the `AppConfig` type in `src/shared/api.ts`.
3. Document it in `docs/HOWTO.md` and here.
4. Tests: `test/research-config.test.ts` shows how config merge is tested; add a case with both shared and local values.

### 14.5 Add UI text (with Japanese)

1. Write the English string in the component through `t("...")` (`web/src/i18n.ts:12`).
2. Add the exact same English key and its Japanese value to `web/src/ja.ts`.
3. Do not translate code, logs, filenames, tool output or model ids. Do not pass dynamic content through `t`.
4. Check the layout in Japanese mode (`npm run desktop -- --japanese`, or open the app with `?lang=ja`).
5. Tests: add the key to `web/src/i18n.test.ts` style render checks and cover both locales in the relevant component test.
6. If the feature is not part of Work/Agents/Traces, it is hidden in Japanese by design (`localizedView`); record that as an explicit scope exception in the plan.

### 14.6 Add an API route

Add the handler in `route()` in `src/server/http.ts` using `method()`, `readJson`, `sendJson`. Use `HttpError(status, message)`. Plug-in routes use `extraRoutes` instead. Test with the patterns in `test/agent-routes.test.ts`.

---

## 15. Testing

| Command | Purpose |
|---|---|
| `npm test` | `vitest run` across `test/`, `web/src/` and `examples/eval/test` only, so repository copies under `runs/` or in worktrees are never collected (`vitest.config.ts`). At most 6 workers; temporary files are removed after the run. Tests that start the real Vivado or Vitis are skipped unless `RUN_SLOW_TESTS=1`, which also runs one test file at a time. |
| `npm run test:windows -- <files>` | Windows wrapper `scripts/test-windows.mjs`: prefers an installed Git Bash over the WSL alias, finds Icarus, reports missing optional tools, then runs Vitest. Use this on Windows (`AGENTS.md`). |
| `npm run typecheck` | `tsc --noEmit` for the root. |
| `npm --prefix web run typecheck` | Web typecheck. `npm run web:build` also type-checks. |
| `npm run quality -- design.v` | Model-free RTL quality gate (`src/cli-quality.ts`). |
| `bash examples/eval/scripts/check_evals.sh` | Checks every eval reference. |

Notable test files (in `test/`): `session.test.ts` and the `session-*.test.ts` family (checkpoint ownership, trace ownership, stop persistence, effort, language, walkthrough ownership); `protocol.test.ts`, `model.test.ts`, `model-protocols.test.ts` (native call formats), `model-completion.test.ts`; `guard.test.ts`; `context.test.ts`; `edit-text.test.ts`, `edit_policy.test.ts`, `hdl-edit-validation.test.ts`; `walkthrough.test.ts`, `fpga-evidence.test.ts`; `escalate.test.ts`, `e4-escalate-wiring.test.ts`; `skills.test.ts`, `skill-learn.test.ts`, `skill-proposal-gate.test.ts`; `workflow*.test.ts`; `agent-store.test.ts`, `agent-routes.test.ts`; `mcp-*.test.ts`; `research-*.test.ts`; `saved-sessions.test.ts`. Web: `web/src/i18n.test.ts`, `ja-agents.test.ts`, `navigation.test.ts`, `settings.test.ts`.

Principles from `AGENTS.md`: reproduce a failure, write the failing test, make the smallest shared fix, rerun the test and relevant regressions, inspect the diff, run `npm run typecheck` for TypeScript changes, and report skipped or unavailable checks explicitly.

Linux qualification: Windows development is not enough for packaging. The packages are built and checked on Linux with `bash scripts/linux/build-desktop.sh --check` and the full build; `docs/REL2-QUALIFICATION-20261216.md` records the last qualification (the README summary: Linux 2,867 passed / 47 skipped / zero failures, both typechecks and package checks pass, with installed Vivado, Qwen, GPT-OSS and sandbox acceptance still open). Evidence belongs in the active plan's evidence log, not in conversation (`AGENTS.md`).

---

## 16. Glossary

| Term | Meaning |
|---|---|
| Act / Plan mode | `SessionMode`. Plan keeps only read-only tools and asks for a numbered plan. |
| Agent | A folder `agents/<id>/` with `agent.json` and `prompt.md`. |
| `ask-first` | Session switch that makes commands and delegations wait for the user. |
| Attempt (Vivado) | One numbered build under `runs/vivado_build/<top>/attempts/<n>/`. |
| `BuildEvidence` | Structured record of a Vivado stage tied to input hashes; status `passed|failed|pending|incomplete|stale`. |
| Checkpoint | Per-turn file snapshot allowing restore of files, chat or both. |
| Compaction | Replacing the middle of the conversation with one model-written summary. |
| Connector | Config under `connectors`: searxng, webFetch, knowledge, learnHarness. |
| Context budget | `contextTokens` of the server profile (default 32768 for trimming). |
| Edit policy | `rewrite` (whole-file for small files) or `minimal` (small line edits). |
| Escalation | Optional move to a bigger server after 2 failed checks. |
| Factory | Supervised multi-attempt pipeline with narrow workers and frozen checks. |
| Guard | `LoopGuard`: blocks repeats and limits calls. |
| `invalid_call` | Internal tool the loop calls for an unreadable `@tool` block. |
| MCP | Model Context Protocol servers whose tools are attached to an agent. |
| Native call | A tool call in the server's or model's own format, converted to `@tool` text. |
| Protected file | A file given in `protect`; edit tools refuse it. |
| Signoff | `executed|unverified|failed|signed-off` decision for a Vivado implementation. |
| Skill | Markdown rule file with `name`, `description`, `always`. |
| Step (session) | A tool call shown in the feed with status. |
| Trace | `trace.jsonl` + `summary.json` of one run or chat. |
| Turn | One user message and everything done to answer it. |
| Verdict | `TurnVerdict`: `passed|incomplete|failed|stale|not-run|not-applicable`. |
| Walkthrough | Per-turn summary event with files, checks and verdict, built without a model. |
| YOLO | Per-session switch that auto-accepts approval cards. |

---

## 17. Known limitations and gaps

These describe the code as it is. They are not commitments.

| Area | Current state | Evidence |
|---|---|---|
| Model request failure | No retry when the request fails or the stream drops; the run ends with `Could not reach the model server at ...` and the user resends. The only retry is the bounded (2) Ollama tool-parse 500 retry. | `src/model.ts:73-74`, catch block in `createStreamFn` |
| Prompt caching | No prompt-cache fields are sent (no `cache_prompt`/`cache_control` anywhere in `src`). Each call resends the full prompt; any caching is server-side. | search of `src` returned no matches |
| Tool protocol | The text `@tool` protocol is the default for every model. Native `tools` are sent only for gpt-oss and Qwen3-Coder ids or when `nativeTools: true`. One tool call per reply. | `model.ts:391-394`, `model.ts` "Only the first call ran" |
| Memory | One free-text file per project, `.agentbench/NOTES.md`, 4000 characters by default, replaced whole by the model and read once at session start. `AGENTS.md` is read with a 6000 character cap. No cross-project or structured memory. | `update_notes.ts:7-8`, `session.ts:158,332,349` |
| Task list | No persisted to-do list or task tool exists; planning is the Plan mode text answer only. | no matching tool in `src/tools/` |
| Evals | All shipped benchmarks target RTL/FPGA (VerilogEval, RTLLM, CVDP, project tasks). Held-out discipline is a convention, not enforced by code. | `examples/eval/` |
| Escalation | Off by default, needs `servers` map; after escalation the per-session reasoning effort is not applied. | `session.ts:621`, `session.ts:1088` |
| Windows shell | `run_shell` uses `cmd.exe /d /s /c`, so POSIX syntax fails on Windows unless a Unix shell is explicitly invoked. | `src/tools/exec.ts:8-15` |
| Shell output | `run_shell` returns only the last 80 lines; a longer log needs a digest (Vivado digest) or a redirect to a file. | `run_shell.ts:6,38-41` |
| `read_file` | 200 lines per call; the model must page. | `read_file.ts:7` |
| MCP tools | Not gated by ask-first, protected-file checks or the approval path. | `session.ts:734` |
| HDL structure check | Applies only to factory-owned complete outputs, not to ordinary chat edits. | `hdl_check.ts` `isCompleteHdlOutput` |
| Compile after edit | Default-on only for the `fpga` agent when the global switch is on, and for factory HDL outputs. | `compile_settings.ts` |
| Subagents | One level deep. Result clipped to 1500 characters. | `agent.ts` (`depth === 0`), `subagent.ts` |
| Japanese | Only Work, Agents, Traces. Model prose language is a request, not a guarantee. Tool names, skills and author-written descriptions stay English. | `docs/JAPANESE-UI.md` |
| Bench in packaged app | Terminal `bench` needs `src/bench.ts` and `tsx`; the README says it is not in the packaged app. | `bin/bench.mjs`, `README.md` |
| Packaging | Linux AppImage/deb cannot be built on Windows; installed Vivado, Qwen, GPT-OSS and sandbox acceptance, and a write-cost slowdown (+37.18%), are recorded as open. | `README.md` status, `docs/REL2-*.md` |
| Autonomous path | Under construction (A0-A7). No single documented user command that goes from specification to bitstream. | `docs/HARNESS-IMPROVEMENT-PLAN.md` |
| Cloud MCP | The Copilot MCP server (plan item 10b) is not built. | `docs/ARCHITECTURE.md` |
| Vivado discovery | Two different search orders exist (build tools vs IP catalog). | `vivado_build.ts:129`, `ip/discovery.ts:38` |
| Thinking loops | There is no detector for a model that loops inside its thinking; only the finish reason `length` is flagged as `runaway` in the trace. | `model.ts:637,655` |

---

## 18. Troubleshooting

Exact strings below were taken from the source. Where I could not find a string, I say so.

| What you see | Meaning | What to do |
|---|---|---|
| Result card named "unreadable call"; text such as `Line "xyz" is not "key: value".` followed by `Use this exact call format for <tool>:` | The model wrote an `@tool` block that `parseReply` could not read (`src/protocol.ts:110`, `session.ts:936` label). It is retried automatically with a format skeleton. | If it repeats, lower reasoning effort, try `nativeTools: true`, or use a stronger model. Check `invalidCalls` in the trace summary. |
| `The @tool line has no tool name.` / `"x" is not a valid tool name (use letters, digits and _).` | Malformed `@tool` line. | Same as above. |
| `Give a command to run.` | `run_shell` was called with no command and no body (`run_shell.ts:28`). | The model should send `command:` or a `---` script. A quoted multi-line `command:` is repaired by the parser. |
| `edit_text needs the text to find, then a line =======, then the new text, after the --- line. Nothing changed.` | `edit_text` body had no separator line of 5+ equals signs (`edit_text.ts:23`). | The model must resend. Nothing was written. |
| `old_text matches N places in <file>. Nothing changed. Add more surrounding lines ...` / `old_text was not found in <file>, even ignoring whitespace.` | Edit target not unique or not present. | Re-read the file and copy lines exactly. |
| `Not applied: an earlier edit in this run changed <file>, so lines a-b may no longer be the lines you meant.` | Stale-view protection for `replace_lines` (`edit_view.ts`). | Read the file again, then edit. |
| `<file> is given and must not be changed.` | The file is protected (testbench or workflow `protect`). | Fix the design instead, or change the workflow's `protect`. |
| `Blocked: you made this exact call 2 times in a row and nothing changed. Do something different.` | `LoopGuard` repeat block (`guard.ts:165`). | Normal; the model should change approach. |
| `Stopped: blocked 3 times for repeating the same steps.` | Third block ends the run (`guard.ts:142`). | Give the agent a new instruction, or rephrase the task. |
| `Stopped after N tool calls. Tell the agent how to continue.` | `maxTurns` reached (`session.ts:1022`). | Send a follow-up, or raise `maxTurns` in `agent.json`. |
| Pill "ran before last edit" on a check | The check ran earlier than the latest source edit, so it does not count (`Feed.tsx:216`). | Re-run the check. |
| Verdict "Not verified" / NOT RUN | No fresh passing required check (section 8). | Run compile and simulation after the last edit. |
| `Simulation finished with no PASS or FAIL lines.` ... `nothing was verified` | Testbench prints no checks. | Add checks or PASS lines. |
| `Plan mode is read-only; switch to Act mode to change files or run commands.` | A write or command tool was attempted in plan mode. | Switch to Act. |
| `Could not reach the model server at <url>: <reason>` | Network or server down; no retry. | Start the server, check `baseUrl`, resend. |
| `Model server answered 400/404/500: ...` | The server rejected the request (wrong model id, context too big, unsupported field). | Check the exact model id; reduce context; check `extra` fields. |
| `The local model produced a tool call the server could not parse. Send your message again.` | Ollama parse error persisted after two retries (`model.ts`). | Resend; consider `think: false` or a different model. |
| Long gray "Thinking" block with no progress, run times out | A reasoning model is looping or overthinking. No detector exists (section 17). | Press Stop, lower effort (Low/Medium), set a `maxTokens` cap, or set `think: false`. In the trace, `finish: length` and `runaway: true` mark a reply cut by the limit. |
| `Context compaction failed; trimmed older messages.` | The summary call failed; older turns were dropped instead. | Start a new session or "Continue from" it. |
| `SearXNG returned HTTP 403.` | The SearXNG instance has the JSON output format disabled or blocks the client. | In SearXNG `settings.yml` allow `json` under `search.formats`, then retry. (`searxng.ts` requests `format=json`.) |
| `Refused local or private address "<host>".` | `web_fetch` blocks local/private hosts. | Set `connectors.webFetch.allowLocal: true` only if you accept that. |
| `Vivado not found; put vivado on PATH or set AGENT_BENCH_VIVADO` | `findVivado` found nothing. | Set `vivado.root` in `config.local.json`, export `AGENT_BENCH_VIVADO`, or add Vivado `bin` to `PATH` (section 6.7). |
| `bench: Node.js not found. Run bench in the Agent Bench terminal, or install Node 22.19+.` (exit 127) | Neither `node` nor `AGENT_BENCH_NODE` exists (`bin/bench:7`). I did not find the string `bench: exec: node: not found` in the source. | Run `bench` inside the app's Terminal, or install Node 22.19+. |
| `Open a folder by running bench . in the Agent Bench terminal.` | `bench <folder>` outside the app (`bin/bench.mjs`). | Run it in the app's terminal. |
| AppImage stops with a sandbox error | Electron sandbox helper not available to an AppImage. | Start with `--no-sandbox` (`build-desktop.sh:71`), or use `install-desktop-entry.sh`, which does so (`install-desktop-entry.sh:43`). |
| Japanese text appears as boxes | Missing CJK font. | Install `fonts-noto-cjk` (Debian/Ubuntu) or `google-noto-sans-cjk-fonts` (Fedora); `build-desktop.sh --japanese` tries to install it. |
| `Requests from other hosts are not allowed.` / `Requests from other sites are not allowed.` (403) | Host/Origin check failed (`http.ts:checkSafety`). | Use `localhost`/`127.0.0.1`, or start with `--host 0.0.0.0` (see section 19). |
| `Stop this session before deleting it.` / `Stop this session before restoring.` (409) | Session is busy. | Press Stop first. |
| `No model server named "<id>" in config.json.` | The chosen server key is missing. | Add it to `config.local.json`. |
| `config.local.json could not be read: ...` | Invalid JSON in the local config. | Fix the JSON. |
| `Working tree has uncommitted changes. Commit or stash first.` / `Work on a branch requires a git repository.` | "Work on a branch" prerequisite not met (`session.ts:219-222`). | Commit/stash, or turn the option off. |
| `Python not found; set AGENT_BENCH_PYTHON to the interpreter path.` | `run_python` found no interpreter. | Set `AGENT_BENCH_PYTHON`. |

---

## 19. Security and safety model

Plain statement: this is a local developer tool. It lets a model run commands in your project folder. The controls reduce accidents; they are not a sandbox.

- **Path confinement.** `resolveInWorkspace` (`src/tools/paths.ts`) rejects empty paths, absolute paths and drive letters ("Use a path relative to the project folder, not ..."), `..` escapes, and symlink escapes by resolving the real path (`canonicalPath`) of the existing prefix; a dangling link fails closed. `writeWorkspaceText` re-checks the path after opening and compares device and inode to defeat a link swapped during open ("The project path changed while opening the file."). Every file tool uses it.
- **Not confined.** `run_shell`, `run_python`, project command tools and MCP tools run as the user with the project as working directory. They can read or write anywhere the user can. Ask-first approval is the control for `run_shell`; there is none for MCP tools (section 4.2).
- **Protected files and testbenches.** `protectedRefusal` blocks edits to files in `protect`; `noTestbench` blocks writing testbenches the task did not request; a factory step may only write its declared outputs.
- **Ask-first vs YOLO.** Ask-first makes commands and delegations wait for Accept; YOLO is per session, off by default, saved with the session, and auto-accepts. Edits are always shown as cards, with a diff, and are checkpointed so they can be restored (files up to 5 MB). Host commands are classified: reboot/shutdown/poweroff/halt and PCI reset/remove writes are always refused.
- **Plan mode.** Only `READ_ONLY_TOOLS` are exposed and any other call is blocked in `beforeToolCall`.
- **HTTP server.** Default bind is `127.0.0.1`. `checkSafety` requires the `Host` header to be one of `localhost`, `127.0.0.1`, `[::1]` or an extra allowed host, and if an `Origin` header is present it must be an http(s) origin whose host is allowed, with no credentials, a bare path `/` and no query or fragment (`http.ts` `allowedAuthority`, `checkSafety`). This blocks DNS rebinding and cross-site requests from a browser. There is no authentication. With `--host 0.0.0.0` the allowed hosts become this machine's hostname and IPv4 addresses (`src/server/main.ts:30-33`) and the server prints "Warning: anyone who can reach <host>:<port> can read and change files in the project folders. Use this only on a network you trust ..." (`main.ts` bottom). Prefer an SSH tunnel (`docs/server.md`).
- **Session and workflow ids.** Validated by regex; session folders may not be symlinks (`http.ts` `directory`).
- **Desktop.** The window uses `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`; the CSP allows only same-origin scripts, styles, fonts, images, and `connect-src` to `self` and loopback websockets (`desktop/csp.mjs`); IPC for preferences is accepted only from the trusted app frame (`isTrustedAppFrame` in `desktop/main.mjs`); navigation and external links are filtered by `desktop/links.mjs` (`isAppPage`, `isSafeExternal`). Preferences are limited to owned key prefixes (`isOwnedPreferenceKey`).
- **Credentials.** Model `apiKey`, MCP `env`, cloud keys and connector headers live in `config.local.json` (not committed; `docs/server.md` says to leave it out of copies). Connector headers and cloud keys can come from environment variables (`"$ENV:NAME"`, `apiKeyEnv`, `tokenEnv`). Traces and sessions live in `runs/`, which stays local; `AGENTS.md` says to keep private traces local.
- **Cloud helper.** Off by default. Names, signals, addresses, hosts, paths and part numbers are replaced with placeholders before leaving; the user sees a preview unless the project's `cloudPolicy` is `auto`; `never` refuses; every message is logged in `.agentbench/cloud-log.jsonl` (`docs/ARCHITECTURE.md`; `src/cloud/redact.ts`).
- **`web_fetch`.** Refuses localhost, `*.localhost`, `*.local` and private addresses unless `connectors.webFetch.allowLocal` is true (`web-fetch.ts:20,45-65`). It does not run scripts; it returns clipped text.
- **Skills and prompt injection.** File contents, web pages and tool output are data returned to the model. There is no filter that prevents a model from following instructions embedded in them; the approval cards and protected files are the practical limit.

---

## 20. Performance notes

- **Token estimate.** `CHARS_PER_TOKEN = 3` (`src/context.ts:8`), chosen because code measured about 3.3 on Gemma 4 E4B and 4 undercounted it. `estimateTokens` is `ceil(chars/3)`. Real usage, when the server reports it, is recorded in the trace (`promptTokens`, `outputTokens`).
- **Budget.** `contextTokens ?? 32768`. Per model call, `transformContext` (`session.ts:~644`):
  1. `trimContext(messages)`: keep the first user message and the last 6 messages whole; older tool results over 300 characters shrink to their first 3 lines plus "(older output trimmed)"; older assistant calls with a `content` argument over 400 characters have the content replaced by the omitted marker (`context.ts:47-72`).
  2. If the estimate is over 85% of the budget (`Math.floor(budget * 0.85)`), `compactContext` asks the model to summarise the middle in at most 300 words ("Summary of earlier work:" with headings goal, decisions, files changed, open problems; `COMPACT_PROMPT`), keeping the first user message and the last 4 messages. The call uses `server.seconds ?? 120` s timeout.
  3. Otherwise `fitContext` (`context.ts:95`) enforces 70% of the budget by trimming with `keepRecent: 4` and then dropping whole oldest tool-call groups that are not protected.
  The full history stays in the trace.
- **Tool output caps.** `read_file` 200 lines per call; `run_shell` last 80 lines; `search_code` 50 matches, 5000 files, 10 s; `web_search` 5 hits of 500 chars; `web_fetch` 4000 chars default; edit tools echo at most about 40 lines; simulation shows 10 failure lines; error-library hints at most 2 (`MAX_HINTS`); Vivado output goes through `digestXilinxLog` and the full log is saved to `.agentbench/logs/`; `repo_map` is capped at 1500 tokens (`MAX_REPO_MAP_TOKENS`); subagent result 1500 chars.
- **Speed metrics.** `createStreamFn` stamps each reply: `ttftMs` (start to first streamed token), `genSeconds` (first token to end), `genTokPerSec = outputTokens / genSeconds`, computed only when the server reported usage (`model.ts:625-635`). These go in the `response` trace event. The session accumulates only real generation time: `executionGenerationMs += outputTokens / genTokPerSec * 1000` for responses with reported, non-estimated usage (`session.ts:609-610`), and `executionMetrics` computes the turn's `tokensPerSec` (`session.ts:~450-459`). If usage was estimated the speed is omitted. The Feed shows `X ~tok/s` per turn (`web/src/work/Feed.tsx:202`) and the walkthrough event stores `seconds`, `modelCalls`, `toolCalls`, `tokensPerSec`, `model` (`walkthrough.ts:~190`). The `usage` event reports `contextTokens`, `outputTokens`, `contextLimit` and temperature to the UI (`shared/api.ts:134`). The Trace screen lists "LLM calls" and "Context (last)" (`TraceScreen.tsx:160`).
- **Waiting is not counted as slow.** The deadline pauses while a question or approval is waiting (`createDeadline` pause/resume in `agent.ts` and `session.ts`).
- **Prompt size.** Tool help and prompts are kept short on purpose (`docs/ARCHITECTURE.md`). The trace `run_start` event records `promptChars`; `RunResult` has `firstPromptTokens` and `lastPromptTokens` to compare. Each added tool, skill or project profile increases every call's prompt.
- **Reasoning cost.** Higher `reasoning_effort` spends tokens in hidden thinking; the README reports a measured slowdown of about 18 s per problem for the harness against about 4 s raw on one benchmark, and `docs/REL2-WRITE-COST-20261216.md` records the open +37.18% RTL write slowdown. Treat both as measurements of those runs, not guarantees.
- **Scheduling.** Chat tool execution is sequential (`toolExecution: "sequential"`). Workflow `parallel` groups never run two agent steps on one server at once.

---

## 21. Life of a request: fixing a Verilog bug

Scenario: the Work screen is open on a project containing `rtl/counter.sv` and `tb/tb_counter.sv`. Agent `fpga`, ask-first on, Act mode. The user types: "The counter wraps one cycle late. Fix it and run the testbench."

1. **Send.** `web/src/work/sessions.ts` posts to `/api/sessions/<id>/message`. `route()` in `src/server/http.ts` runs `checkSafety`, matches the `sessionRoute` regex (`http.ts:1024`), and calls the session's send path. The session was created earlier by `POST /api/sessions` -> `engine.createSession` (`engine.ts:162`) -> `createSession` (`session.ts:216`), which called `loadAgent` (`agent.ts:330`) with `chat: true`, building the prompt from `agents/fpga/prompt.md`, enabled skills, `renderToolHelp` (`protocol.ts:164`), `AGENTS.md`, the project profile and notes.
2. **Turn start.** `run()` in `session.ts` creates a fresh `LoopGuard` (`maxCalls` 40), emits `status: working`, awaits `initTurnCheckpoint` (`checkpoints.ts:73`), optionally prepends IP pins on turn 1 (`withIpReference`), and calls `agent.prompt(text)` on the pi-agent-core `Agent`.
3. **Context.** `transformContext` (`session.ts:~644`) trims and, if needed, compacts. Tokens are estimated at 3 chars per token against `contextTokens`.
4. **Model call.** `createStreamFn` (`model.ts:410`) writes a `request` trace event, POSTs `{...extra, model, messages, stream: true, ...}` to `<baseUrl>/chat/completions` through `longFetch`, and `readReply` (`model.ts:216`) streams text and thinking to the UI through `onDelta`.
5. **First tool call.** The model replies `@tool read_file / path: rtl/counter.sv / @end`. `recoverNativeCall` finds nothing to convert; `parseReply` (`protocol.ts:62`) yields a call; `checkCall` (`model.ts:152`) validates arguments. A `response` trace event stores text, reasoning, token counts, `ttftMs`, `genTokPerSec`.
6. **Gates.** `beforeToolCall` (`session.ts:722`): mode is act; `guard.check` allows; not MCP; `protectedRefusal` ignores read tools; it is not an edit or delegation, so no card. The tool runs through `toAgentTool` (`agent.ts:208`) -> `readFile.run` (`read_file.ts`), which confines the path with `resolveInWorkspace` and records the lines seen (`recordRead`). The result returns as `@result read_file ok` plus numbered lines.
7. **Second call: edit.** The model sends `@tool edit_text / path: rtl/counter.sv / --- old / ======= / new / @end`. `beforeToolCall` runs `protectedRefusal` (not protected), then `planFileChanges` (`file_changes.ts:26`) -> `editTexts` + `planEditText` compute the new file without writing. `requestApproval` (`session.ts:498`) emits a `proposal` event with a line diff; because ask-first is on and YOLO is off it is `pending`, the status becomes `waiting`, and the Feed shows Accept/Skip. The user clicks Accept: `POST .../resolve` calls `session.resolve`, the promise resolves, and the step becomes `running`.
8. **Checkpoint and write.** Before running, `recordFileBeforeWrite` (`checkpoints.ts:78`) saves the old bytes under `runs/sessions/<id>/checkpoints/<turn>/`, and `snapshotFiles` takes a before-image. `editText.run` (`edit_text.ts`) re-checks protection and omitted content, applies the edit, runs `autofixVerilog` for `.sv`, writes with `writeWorkspaceText` (`paths.ts`), and records the edit view. Result: "Replaced text at line N of rtl/counter.sv. File now has M lines." plus an echo of the changed region.
9. **After the tool.** `afterToolCall` computes `changedSince` to know the file really changed, emits `file` and updates the proposal's `changed` flag, and, if compile-after-edit is on for this agent, runs `compileAfterEdit` (`edit_compile.ts`) and appends its text to the result. The project profile is marked dirty so it refreshes before the next call.
10. **Check.** The model calls `@tool run_sim / files: rtl/counter.sv tb/tb_counter.sv / @end`. No approval card (not an edit; `run_sim` is a plain tool). `runSim.run` (`run_sim.ts`) compiles (`compileFiles`), runs `commands.simulate`, counts PASS lines, returns `ok` and a `simOutcome`. If it fails, `FailureDebugger.afterSim` fingerprints the failure, may add a waveform window, and `LoopGuard.noteResult` counts repeated fingerprints; up to two library hints are appended.
11. **Final answer.** The model replies without an `@tool` block ("Fixed: ... the testbench passes"). `parseReply` returns `final`. The loop ends.
12. **Turn finish.** The session finalizes the checkpoint (`finalizeTurnCheckpoint`), then `buildWalkthrough` (`walkthrough.ts:90`) assembles the changed files, the `run_sim` check (`simOutcome.status === "passed"` and no later edit), required checks `compile` + `simulation` (`defaultRequiredChecks`), `inputCoverage` (both edited and tested files used), and `turnVerdict` (`evidence.ts:197`). The result is `state: "passed"` only if the simulation freshly passed on every edited HDL file; otherwise `incomplete`, `failed` or `stale`. If edits happened and no check passed, `verificationReminder` (`session.ts:137`) is queued once as a follow-up to the model.
13. **Persistence.** The server saves `session.json` and `state.json` (`http.ts:132,139`); the trace folder `runs/<stamp>-fpga-session/` holds `trace.jsonl` with every `request`, `response`, `tool_result`, `guard` and `note` event and a `summary.json`; the Trace screen reads these through `/api/traces` and `readTrace` (`src/traces.ts:18`).
14. **If it goes wrong.** Stop calls `abort`; the model fetch is aborted ("Stopped."); pending approval promises resolve false. Restore from the checkpoint with `POST .../restore` to put the file back.
