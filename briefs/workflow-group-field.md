# Brief: a `group` field on workflows

Read `briefs/common.md` first. Work in this folder on the current branch. Do not run git commands. TDD. No new packages. Never touch `workflows/workflow-1.json`, `workflows/tutorial-counter.json`, `config.local.json`, `autoresearch/`, `workflow-tutorial/`. This brief explicitly allows editing `src/shared/api.ts` for the `Workflow` type.

Problem: the workflow dropdown (commit 8c5af9d) assigns groups from a fixed list of known ids in `web/src/workflows/selector.ts`, so any new bundled or example workflow lands in the wrong group.

Change:
1. Add optional `group?: "yours" | "starters" | "examples" | "evaluation"` and keep optional `description?: string` on the shared `Workflow` type (`src/shared/api.ts`); remove the local `WorkflowItem` intersection type.
2. Set `group` where workflows are loaded, from where each one comes from (read the loader code): the writable user `workflows/` folder → `yours`; bundled daily starters → `starters`; `examples/**` → `examples`; the eval plug-in's `examples/eval/workflows/` → `evaluation`. A `group` written inside a workflow JSON file is ignored for loading (the source decides), so a copied example becomes `yours` once saved by the user. Do not write `group` into saved workflow files.
3. `selector.ts` groups by `workflow.group`; delete the fixed id list. A workflow without `group` goes to "Your workflows".
4. Update tests that compare `listWorkflows()` results exactly (for example `test/user-workflows.test.ts`) to include `group`.

Checks: `npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, `npx.cmd vitest run --testTimeout=90000 --hookTimeout=90000` with `C:/iverilog/bin` on PATH.

Round notes: append "Group field" to `docs/rounds/2026-11-29-workflow-selector.md`.
