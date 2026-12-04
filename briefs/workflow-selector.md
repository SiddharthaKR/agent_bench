# Brief: workflow selector, a dropdown with search

Read `briefs/common.md` first. Work in this folder on the current branch. Do not run git commands. TDD. No new packages. Never touch `workflows/workflow-1.json`, `workflows/tutorial-counter.json`, `config.local.json`, `autoresearch/`, `workflow-tutorial/`.

Owner's decision (approved): on the Workflows screen (`web/src/workflows/WorkflowsScreen.tsx`), replace the row of one button per workflow with:

1. **One selector** showing the selected workflow's name. Opening it shows a search box at the top (filters by name and description as you type, keyboard: arrows, Enter, Esc) and the workflows in groups:
   - **Your workflows** — user-created or edited (writable `workflows/` folder),
   - **Daily starters** — the bundled daily-work starters,
   - **Examples** — workflows from `examples/` samples (RFSoC board, PyRPL, ...),
   - **Evaluation** — workflows from the eval plug-in (only when it is loaded).
   Work out each workflow's group from where it comes from (read the code that loads them; don't guess). An empty group is not shown.
2. **"+ New workflow"** as a small button next to the selector (same behaviour as today's "New workflow" button).
3. The "Workflow tutorial" button and the Ready/Saved badge stay where they are. Everything below (name, task, steps, variables, past runs) is unchanged.
4. Remember the last selected workflow per project (existing per-viewer storage pattern, wrapped in try/catch).
5. Styling from the existing theme variables; works in light and dark; no new screen or panel.

Update `docs/GUIDE.md` and `web/src/guide/steps.ts` together if they describe the workflow buttons. Update any screen tests that click workflow buttons by name.

Checks: `npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, `npx.cmd vitest run --testTimeout=90000 --hookTimeout=90000` with `C:/iverilog/bin` on PATH.

Round notes: `docs/rounds/2026-11-29-workflow-selector.md`.
