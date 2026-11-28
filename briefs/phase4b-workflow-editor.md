# Phase 4b: image preview, run part of a workflow, a server per agent step

You work alone; nobody can answer questions. Read `briefs/common.md` (follow its "Test first (TDD)" section), `docs/plan-big-models.md` (Phase 4b), `src/workflow.ts`, `src/shared/api.ts`, `src/server/http.ts` (workflow-run and file routes), the workflow screen in `web/src/` and `web/src/work/` (`tabs.ts`, `useFile.ts`, `Editor.tsx`). Smallest complete change; no new dependencies. When a choice is not settled here, take the smaller option and list it under "Choices I made" in `docs/rounds/2026-11-28-phase4b.md` (write it as you go). Do not commit. Do not touch `config.local.json` or `workflows/workflow-1.json`.

## 1. Image preview

- Opening a `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp` or `.svg` file from the file tree opens a preview tab instead of the text editor: the image fits the tab (never upscaled past 100%), with its size in pixels and file size shown above it.
- **Routes:** a route serves the file's raw bytes from inside the project folder, with the right content type. It uses the same folder check as the other file routes; a path outside the folder is refused. Cap 20 MB.
- **SVG security:** an SVG is shown through `<img>` (so its scripts never run), never inlined into the page. Add `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'` and `X-Content-Type-Options: nosniff` on that route.
- **Reload:** the preview reloads when the file changes on disk (the same way open text tabs notice changes), so a plot rewritten by a workflow step shows up again without reopening.
- Preview tabs are never saved and never count as unsaved.
- Tests first:
  - the image-type check by extension
  - the route serves bytes with the right type, refuses `../`, refuses over 20 MB
  - the SVG headers are present
  - preview tabs never report unsaved

## 2. Run part of a workflow

- The run request takes optional `fromStep` and `toStep`. Each is a step id or a 1-based index. Steps before `fromStep` are skipped and steps after `toStep` are not run. Both are checked against the workflow; a bad value is a 400 with a clear message, and nothing runs.
- **Skipped steps:** they show as "skipped" in the run view and the trace. Files they wrote earlier are used as they are on disk.
- **onFail jumps:** an onFail jump to a step before `fromStep` is allowed (the user asked to start later, not to forbid going back). The run never goes past `toStep`; when it would, it stops with status "stopped at step N" and is not counted as a failure.
- **UI:** the workflow run panel gets "Start from" and "Stop after" selects (default: first and last step).
- Tests first:
  - from/to by id and by index
  - bad values give 400
  - skipped steps are marked
  - an onFail loop inside the range still works
  - the run stops at `toStep` with the right status
  - a run with neither set is unchanged (the existing workflow tests pass untouched)

## 3. A model server per agent step

- `AgentStep` gets an optional `server` (a server name from the config). When it is set, that step uses that server, its model list, and its `seconds`, `maxTokens` and `contextTokens`. Otherwise the step uses the run's server, as today.
- **Checking:** `validateWorkflow` reports an unknown server name before the run starts.
- **Step editor:** a "Server" select shows "(run's server)" plus the configured servers.
- **Traces:** each step's trace and the run view show which server and model the step used.
- Judge steps get the same optional `server`.
- Tests first:
  - a step with `server` calls that server (use the existing fake-model test helpers)
  - a step without `server` uses the run's server
  - an unknown server fails validation
  - the trace records the server

## Checks

- `npx.cmd tsc --noEmit` (root and `web/`).
- `npx.cmd vitest run` with `C:/iverilog/bin` on PATH. 2 quality tests already fail on this PC because of its local config; say if anything else fails.
- `npm.cmd run web:build`.
- Report the counts, each new test, and that you saw it fail first.
- Confirm the existing workflow, session and VerilogEval tests pass unchanged.
