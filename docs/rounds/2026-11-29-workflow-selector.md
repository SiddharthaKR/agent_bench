# 2026-11-29: Workflow selector dropdown with search

## Summary
- Added `web/src/workflows/selector.ts` with `workflowGroup`, `groupWorkflows`, `nextHighlightIndex`, `pickInitialWorkflow`, and `lastWorkflow` (per-project `localStorage` key `"ab.workflow." + folder`, wrapped in `try/catch`).
- Added `web/src/workflows/WorkflowSelector.tsx`: a searchable dropdown showing the selected workflow's name, search input filtering by `name` and `description` as you type, keyboard navigation (`ArrowDown`, `ArrowUp`, `Enter`, `Escape`), and grouped sections (**Your workflows**, **Daily starters**, **Examples**, and **Evaluation** only when the eval plug-in is loaded), omitting empty groups.
- Updated `web/src/workflows/WorkflowsScreen.tsx` to replace the row of workflow buttons with `<WorkflowSelector />` and a small **+ New workflow** button, keeping **Workflow tutorial**, the Ready/Saved badges, and everything below unchanged.
- Added theme-variable styling in `web/src/workflows/workflows.css` for light and dark themes.
- Added TDD unit and component tests in `web/src/workflows/selector.test.ts` and `web/src/workflows/WorkflowSelector.test.tsx`.

## Checks
- `npx.cmd tsc --noEmit`: passed.
- `npx.cmd tsc --noEmit -p web/tsconfig.json`: passed.
- `npm.cmd run web:build`: passed.
- `npx.cmd vitest run --testTimeout=90000 --hookTimeout=90000` (with `C:/iverilog/bin` on PATH): 167 test files passed, 1150 tests passed.

## Group field
- Added optional `group?: WorkflowGroup` (`"yours" | "starters" | "examples" | "evaluation"`) and `description?: string` to `Workflow` in `src/shared/api.ts`; removed the local `WorkflowItem` type.
- Updated `src/engine.ts` (`listWorkflows` and `saveWorkflow`) to assign `group` from the workflow's source folder (ignoring any `group` in JSON) and omit `group` when saving to `userWorkflowsDir`.
- Updated `web/src/workflows/selector.ts` and `web/src/workflows/WorkflowSelector.tsx` to group by `workflow.group` (defaulting to `"yours"` / "Your workflows") and removed the fixed ID lists.
- Updated `test/user-workflows.test.ts`, `web/src/workflows/selector.test.ts`, and `web/src/workflows/WorkflowSelector.test.tsx`.
- Checks: `npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, and `npm.cmd run web:build` passed; `npx.cmd vitest run --testTimeout=90000 --hookTimeout=90000` passed 166/167 files (1150/1151 tests) with `test/starters.test.ts` timing out at its 60s per-test limit under parallel load, and `test/starters.test.ts` passed 12/12 when run individually.
