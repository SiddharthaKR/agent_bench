# Phase 2e: checkpoints, Plan and Act, walkthrough

You work alone; nobody can answer questions. Read `briefs/common.md` (follow its "Test first (TDD)" section), `docs/plan-big-models.md` (Phase 2e) and `docs/research/2026-11-28-harness-features.md`. The `AGENTS.md` item of 2e is already done (Phase 2d). Smallest complete change; reuse `src/session.ts`, the saved sessions under `runs/sessions/<id>/`, and the existing proposal and step events. No new dependencies, no git. When a choice is not settled here, take the smaller option and list it under "Choices I made" in `docs/rounds/2026-11-28-editor-2e.md` (write it as you go). Do not commit. Do not touch `config.local.json`.

## 1. Checkpoints (from Cline)

Goal: undo the agent's work back to any step, without git, and without copying a whole project. Vivado repos are large.

- Before a session's tool writes a file (`write_file`, `replace_lines`, `update_notes`, and accepted proposals), save the file's previous content once per user turn: `runs/sessions/<id>/checkpoints/<turn>/`, with a `manifest.json` listing each path and whether it existed. Files under 5 MB only; a bigger file is listed as "not restorable" and the step says so.
- A checkpoint is the state at the start of each user turn: turn 1, turn 2, and so on.
- **Restore files to a turn:** put back every file the agent changed since that turn, newest first, using the saved contents. Files that did not exist before are deleted. Only files the agent wrote are touched; your own edits to other files are never changed. Say this in the UI.
- **Restore chat to a turn:** cut the session's events and model history back to just before that turn's user message.
- **Restore both.**
- Refused while the session is working.
- Server routes: list checkpoints (turn, time, first 60 characters of that turn's message, files changed) and restore (`files`, `chat` or `both`).
- UI: each user message in the feed gets a small "Restore…" menu with the three choices and a confirm that lists the files that will change. After a restore, a `note` event: "Restored files to turn 3: 4 files".
- Tests first:
  - a write saves the old content once per turn
  - a new file is deleted on restore
  - restoring turn 1 after turns 2 and 3 undoes both, newest first
  - restoring chat cuts events and history
  - a file the agent never touched is left alone
  - over 5 MB is listed as not restorable
  - restoring while working is refused
  - the checkpoints survive a server restart (they are files)

## 2. Plan and Act modes (from Cline and Antigravity)

- A session mode: `act` (default, today's behaviour) or `plan`. A switch in the agent panel next to "Ask me before edits".
- In **plan** mode the agent gets only read-only tools: read files, list or search, and `ask_user` if the agent has it. The system prompt adds one short paragraph: read what you need, then reply with a plan as a numbered task list (files to change, checks to run), and do not change files.
- When a plan reply ends, the feed shows it with **Approve and act** and **Revise** buttons:
  - **Approve:** switches to act mode and sends "Carry out the approved plan above." as the next message.
  - **Revise:** focuses the message box.
- The mode is saved with the session.
- It must not affect workflow steps or VerilogEval runs.
- Tests first:
  - plan mode exposes no writing or command tools
  - a write attempted in plan mode is refused with a clear message
  - approve switches the mode and sends the message
  - the mode persists across a restart
  - runAgent (workflow and eval) is unchanged

## 3. Walkthrough at the end of a turn (from Antigravity)

- When a turn ends (status back to idle) and the turn ran at least one tool, add a `walkthrough` event built **by code from that turn's events**, with no model call:
  - files changed, each with lines added and removed (from proposals or writes)
  - checks that ran (`compile`, `lint`, `synth`, `run_sim`, terminal-free) with pass/fail and the first error line
  - model calls, tool calls, seconds, and the speed figure if known
- Put the builder in a pure function with tests first:
  - a turn with two writes and a failing compile
  - a turn with no tools gives no walkthrough
  - line counts from diffs
- UI: a compact card at the end of the turn in the feed; file names open the file; failed checks are in the warning colour.

## Checks

`npx.cmd tsc --noEmit` (root and `web/`), `npx.cmd vitest run` with `C:/iverilog/bin` on PATH (2 quality tests fail on this PC from its local config before your change; say if anything else fails), `npm.cmd run web:build`. Report the counts, list each new test and that you saw it fail first, and confirm that the existing agent, workflow and VerilogEval tests still pass unchanged.
