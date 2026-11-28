# Newcomer docs: architecture, glossary, how-tos

You work alone; nobody can answer questions. Read `docs/plan-big-models.md` ("Easy to understand and change"), `README.md`, `docs/usage.md`, `examples/README.md`, `examples/eval/README.md`, and enough of `src/`, `web/src/`, `desktop/` and `agents/` to describe them **accurately**. Every file path, function name and command you write must exist; check each one with grep. Notes go in `docs/rounds/2026-11-28-docs.md`. Do not commit. **Docs only: change no code.**

**Audience:** a new FPGA engineer or developer joining the team who wants to use or change Agent Bench. Plain, short sentences. No marketing.

## Write

1. **`docs/ARCHITECTURE.md`**
   - One diagram (Mermaid `flowchart`) of how a request flows: desktop window or browser → web UI → local HTTP server (`src/server/http.ts`) → engine (`src/engine.ts`) → session (`src/session.ts`) / workflow (`src/workflow.ts`) → agent loop on pi-agent-core (`src/agent.ts`, `src/model.ts`) → tools (`src/tools/`, project commands, MCP) → model server (LM Studio / Ollama, OpenAI-compatible).
   - Then one short section per part: what it does, its main file(s), and what to read first.
   - Cover:
     - sessions, checkpoints and plan mode
     - context and compaction
     - skills, MCP and agents
     - project commands (`project.json`) and starters
     - the terminal (pty)
     - the git option and Try on both
     - saved runs and `run_workflow`
     - traces
     - the desktop app (Electron, `appPaths`)
     - the plug-in seams that `examples/` use (special workflow steps, `extraRoutes`, `web/src/eval-plugin.ts`)
   - A "Where data lives" table: config files, `runs/` subfolders, sessions, traces, the user data folder in the desktop app.
2. **`docs/GLOSSARY.md`:** short definitions of harness, agent, subagent, session, turn, checkpoint, plan mode, walkthrough, workflow, step (agent / command / special), onFail, skill, MCP server, project command, agent tool, starter, model server, context budget, compaction, trace, raw vs harness vs cheap-first, dev vs held-out, Try on both, example (the `examples/` folders).
3. **`docs/HOWTO.md`:** each item in 3–8 numbered steps with the exact file to edit and a test to add:
   - add a model server
   - add a project command and make it an agent tool
   - add a built-in tool (a `ToolSpec`)
   - add a skill or import one
   - add an MCP server
   - add a workflow, and a new workflow step type through the plug-in hook
   - add a starter
   - add a board/part preset
   - add an example folder that can be deleted safely
   - run the tests, build the desktop app (Linux AppImage on the server)
4. **`README.md`:** keep it short; make sure its top links to the three new docs and to `examples/`.

## Checks

- Every path or command in the new docs exists. Write a tiny script under `docs/` only if needed; otherwise grep each one. List them in the round notes with ✓.
- The Mermaid diagram is valid syntax (simple flowchart, no exotic features).
- `npx.cmd vitest run` is still unchanged (you changed no code).
