# Phase 2d: context budget, compaction, and project memory

You work alone; nobody can answer questions. Read `briefs/common.md` (follow its "Test first (TDD)" section), `docs/plan-big-models.md` (Phase 2d and 2e's `AGENTS.md` item) and `src/context.ts`, `src/session.ts`, `src/agent.ts`. Smallest complete change; no new dependencies. When a choice is not settled here, take the smaller option and list it under "Choices I made" in `docs/rounds/2026-11-28-editor-2d.md` (write it as you go). Do not commit. Do not touch `config.local.json`.

Background: local models have small contexts. Today `trimContext` keeps the first user message and the last 6 messages whole, and cuts older tool output to 3 lines. It has no token budget, no summary, and no memory across sessions.

## 1. Token budget

- Estimate tokens as characters / 4: a pure function, the same estimate everywhere.
- The budget is the server's `contextTokens` (Phase 1 field), else 32768.
- Before each model call, if the messages would go over **70 %** of the budget, trim oldest-first:
  - The system prompt, the first user message and the last 4 messages stay whole.
  - Then shorten old tool results to 3 lines and old file bodies to the omitted note, as `trimContext` does today.
  - Then drop the oldest middle messages, whole tool-call and tool-result pairs together (never leave a tool result without its call).
- Use this in both `src/agent.ts` runs and `src/session.ts` sessions, wherever `trimContext` is called now. Keep `trimContext`'s current behaviour as the first stage, so short runs behave exactly as before.
- Tests first:
  - under budget nothing changes
  - over budget the protected messages stay
  - pairs are never split
  - the result fits the budget

## 2. Compaction (summary)

- When the estimate goes over **85 %** of the budget even after trimming, or when the user asks for it, replace the oldest middle messages with one summary message.
- The summary is written by one model call with a short fixed prompt. Its four headings are: goal, decisions, files changed, open problems; at most 300 words.
- The summary text starts with `Summary of earlier work:`.
- The full history stays in the trace and in the saved session (`runs/sessions/<id>/`). Only what is sent to the model shrinks.
- At most one compaction per model call. If the summary call fails, fall back to the trimming in step 1 and add a `note` event.
- Make the summarizer an injected function, so tests use a fake.
- UI:
  - a "Compact" button in the agent panel (disabled while working)
  - a `note` event "Context compacted: <before> → <after> tokens" in the feed
- Tests first, with a fake summarizer:
  - compaction triggers above 85 %
  - the summary replaces only middle messages
  - a failed summary falls back
  - at most once per call

## 3. Project memory: `AGENTS.md` and `.agentbench/NOTES.md`

- **At session start**, if the project folder has `AGENTS.md` (your rules and facts) and/or `.agentbench/NOTES.md` (the agent's notes), add them to the system prompt under the headings "Project instructions" and "Project notes". Each is capped at 6000 characters, with a note when cut.
- They are part of the system prompt, so trimming and compaction never remove them.
- **Interactive sessions only.** Workflow steps and VerilogEval runs do not read them, because their folders hold only the task files.
- **Tool `update_notes`** (sessions only):
  - It replaces `.agentbench/NOTES.md` with the given text, at most 4000 characters.
  - Its description says: keep it short, state facts, decisions and open items, and update it at the end of a task.
  - It shows as a step in the feed, and the file is opened as a proposal when "Ask me before edits" is on, like other writes.
- The file tree shows `.agentbench/` like other folders.
- Tests first:
  - both files land in the system prompt
  - the caps
  - missing files are fine
  - workflow and eval runs ignore them
  - `update_notes` writes only `.agentbench/NOTES.md` and refuses more than 4000 characters

## 4. Context figure

The agent panel's Context cell shows `used / budget` and turns to the warning colour above 70 %. Its tooltip says how it is estimated (characters / 4).

## Checks

`npx.cmd tsc --noEmit` (root and `web/`), `npx.cmd vitest run` with `C:/iverilog/bin` on PATH (2 quality tests fail on this PC from its local config before your change; say if anything else fails), `npm.cmd run web:build`. Report the counts, list each new test and that you saw it fail first, and confirm that the existing VerilogEval and agent tests still pass unchanged.
