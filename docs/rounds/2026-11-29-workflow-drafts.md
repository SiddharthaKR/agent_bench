# Round notes: item 7 — workflow drafts with AI (2026-11-29)

## What was built

- **Server (`src/workflow-draft.ts`, `src/engine.ts`, `src/server/http.ts`, `src/config.ts`):**
  - `POST /api/workflows/draft` (`{ goal, folder, server? }`) builds one prompt with the `Workflow` format, `project.json` named commands, available agents (skills and tools), and up to 2 example workflows picked by step types and goal overlap (capped under ~8k tokens).
  - Server selection uses `draftServer` from config (`config.json` / `config.local.json`) by default; if unset, falls back to the session's server and returns `"Set a big model for drafts in config (draftServer)"` once.
  - Parses JSON (stripping code fences), checks `validateWorkflow` and agent/command references, extracts invented commands into `newCommands` (`[{ name, command, description }]`), retries once with errors on parse/validation failure, and returns errors + raw reply if the second attempt still fails.
- **Chat tool (`src/session.ts`, `src/agent.ts`, `src/agent-store.ts`, `src/engine.ts`):**
  - `propose_workflow(goal)` listed in `SESSION_TOOLS` (off by default on `general` and `fpga`, excluded from workflow agent steps). Calls `draftWorkflow` without saving or running, and attaches `workflowDraft` to the `step` event.
  - `web/src/work/Feed.tsx` shows a **Draft ready — open in Workflows** button that dispatches `ab:open-workflow-draft` and switches to the Workflows view.
- **UI (`web/src/workflows/WorkflowsScreen.tsx`, `web/src/workflows/draft.tsx`, `web/src/workflows/workflows.css`):**
  - **Draft with AI** button next to **+ New workflow** opens an inline goal textarea + **Draft** button (spinner + **Stop** while running).
  - Opens the draft in the workflow editor marked **Draft — not saved**, with any `newCommands` listed at the top with **Accept** / **Remove**.
  - **Save** writes accepted commands to `project.json` and saves the workflow; **Discard** or leaving the Workflows screen drops the draft without writing anything.
- **Docs (`docs/WORKFLOW-GUIDE.md`, `docs/GUIDE.md`, `web/src/guide/steps.ts`):**
  - Added "Draft with AI" section and updated the workflow guide/tour step.

## Checks

- `npx.cmd tsc --noEmit`: passed.
- `npx.cmd tsc --noEmit -p web/tsconfig.json`: passed.
- `npm.cmd run web:build`: passed.
- Item 7 tests (`test/workflow-draft.test.ts`, `test/propose-workflow-tool.test.ts`, `web/src/workflows/draft.test.tsx`): 3 files, 13 tests passed.
- Full `npx.cmd vitest run --testTimeout=90000 --hookTimeout=90000` (with `C:/iverilog/bin` on `PATH`): 166/171 test files passed (1163/1168 tests). Five pre-existing tests timed out under parallel load; re-running them confirmed `test/eval-isolation.test.ts`, `test/saved-runs.test.ts`, `test/traces.test.ts`, and `examples/eval/test/bench-rtllm.test.ts` pass, while `test/starters.test.ts` (`app builds and core tests pass with examples/zcu208 and examples/pyrpl deleted in a temporary copy`) still hits its hardcoded 60 s per-test timeout on Windows (~65–85 s needed for temp-copy build + core vitest).
- Live Ollama (`local-fast` at `http://localhost:11434/v1`, `gemma4-e4b-ctx32768:latest`): drafted a valid 3-step workflow (`write_rtl` -> `write_tb` with `protect: ["{counter_file}"]` -> `simulate` using `projectCommand: "sim"` and `onFail: { goTo: "write_rtl", maxRounds: 3 }`) for `"Write and simulate a 4-bit counter in Verilog"` in `workflow-tutorial-2`, with `newCommands: []` and `notice: "Set a big model for drafts in config (draftServer)"`.
- Re-verified item 7 tests (`test/workflow-draft.test.ts`, `test/propose-workflow-tool.test.ts`, `web/src/workflows/draft.test.tsx`): 3 files, 19 tests passed.
