# Last stage: saved workflow and VerilogEval runs, and a run_workflow tool

You work alone; nobody can answer questions. Read `briefs/common.md` (follow its "Test first (TDD)" section), `docs/plan-big-models.md` ("Last stage" and Phase 4b), `src/server/http.ts` (the `runs` and `evalRuns` maps and their routes), `src/workflow.ts`, `src/eval-run.ts`, `src/engine.ts`, `src/session.ts` and how 2c saves sessions (search for `saved` and `sessions` in `src/`), and the Workflows screen in `web/src/workflows/`. When a choice is not settled here, take the smaller option and list it under "Choices I made" in `docs/rounds/2026-11-28-last-stage.md` (write it as you go). Do not commit. Do not touch `config.local.json` or `workflows/workflow-1.json`.

**Rules:**
- **No new dependencies.**
- **Two other builders are working at the same time:** one on `src/wave/`, `src/regmap/`, `src/tbgen.ts` and `src/command-presets.ts`, one on `src/project-tasks.ts`, `tasks/`, `scripts/project_tasks.ts` and `workflows/cheap-first*.json`. Do not edit those files.

## 1. Saved workflow runs

- Every workflow run saves its state to `runs/workflow-runs/<id>/run.json`: the workflow, the task, the folder, the server, the from/to steps, each step's status, text, ms, server and model, the log, and the times started and ended.
  - It saves on each state change, throttled to at most once per second, plus a final save.
  - Writes are atomic: write to a temp file, then rename.
  - Reuse the session saving helpers where they fit.
- **After a server restart:** finished runs are listed and open read-only. A run that was running when the server stopped is marked "interrupted" and can be **resumed from its current step** (the existing `resume`, rebuilt from the saved state).
- **Routes:**
  - `GET /api/runs` lists saved runs (newest first; id, workflow name, task's first line, status, started, seconds)
  - `GET /api/runs/:id` returns one, live or saved
  - `DELETE /api/runs/:id` deletes a finished one
- **UI:** the Workflows screen gets a "Past runs" list. Opening one shows the same run view, read-only, with a Resume button only for interrupted or paused runs. Damaged run folders are skipped, never crash the list (the same rule as sessions).
- Tests first:
  - save and load round-trip
  - throttling
  - an atomic write survives a crash simulated between the write and the rename
  - a restart lists the run, a running one becomes interrupted, and resume continues from the right step
  - a damaged folder is skipped
  - delete refuses a running run

## 2. Saved VerilogEval runs

- The same for eval runs: `runs/eval-runs/<id>/run.json` with the live problem list (each problem's status, verdict, attempt, seconds).
- They are listed in the Results screen (or the screen that shows eval runs today) as past runs and reopen read-only. An interrupted run shows which problems never finished. Resume is not needed; offer "Run the unfinished ones again" as a new run with only those problems.
- **Never read held-out traces.** Only the list state is saved, which the app already shows.
- Tests: round-trip, interrupted marking, and that "Run the unfinished ones again" passes exactly the unfinished problem ids.

## 3. A `run_workflow` agent tool (interactive sessions only)

- Arguments: `workflow` (the id of a saved workflow in this project or app), `task`, optional `fromStep` and `toStep`.
- It starts the run on the session's server and folder, and waits for it to finish, honouring the session's Stop (which stops the run).
- It returns the final status, each step's one-line result, and the first failing step's text (at most 40 lines).
- **Off by default:** agents list it in `agent.json` to get it. Add it to the FPGA agent. Never in plan mode, and never inside a workflow's own agent steps (no runs inside runs).
- The run also appears in Past runs.
- Tests:
  - a fake workflow runs and the tool returns its summary
  - Stop stops the run
  - plan mode excludes it
  - an agent step inside a workflow cannot get it
  - an unknown workflow id gives a clear error

## Checks

- `npm.cmd install` first (this is a fresh worktree).
- `npx.cmd tsc --noEmit` (root and `web/`).
- `npx.cmd vitest run` with `C:/iverilog/bin` on PATH. The process-tree kill test can flake under load; say if anything else fails.
- `npm.cmd run web:build`.
- Report the counts, each new test, and that you saw it fail first.
