# Round notes: Last stage — saved runs and `run_workflow` (2026-11-28)

## Choices I made

1. **Shared files untouched:** Kept `src/shared/*`, `web/src/api.ts`, and `web/src/App.tsx` untouched. Placed saved-run persistence types and helpers in `src/run-store.ts`, and added screen-local API clients in `web/src/workflows/runs-api.ts` and `web/src/results/eval-runs-api.ts`.
2. **Atomic and throttled saving:** Extracted `writeJsonAtomic`, `safeStoreDir`, `readJsonSafe`, and `createThrottledSaver` in `src/run-store.ts`, and reused `writeJsonAtomic` in `src/server/http.ts` for session saves as well as workflow and VerilogEval run saves.
3. **Resume after restart:** Added optional `restore?: WorkflowRunState` to `createWorkflowRun` (`src/workflow.ts`) and `id`/`restore` passthrough in `src/engine.ts` (matching `createSession`), so `POST /api/runs/:id/resume` rebuilds an interrupted or paused saved run and resumes from its saved `current` step.
4. **Workflow lookup and nesting guard for `run_workflow`:** `run_workflow` checks `<workspace>/workflows/<id>.json` first and then `<appRoot>/workflows/<id>.json`. `loadAgent()` in `src/agent.ts` filters out `"run_workflow"` (matching `"repo_map"`), so workflow agent steps and subagents never receive it; `createSession()` in `src/session.ts` wires it into act-mode tools only (not `READ_ONLY_TOOLS`), so plan mode excludes it.
5. **Unfinished eval re-runs:** On the Results screen, "Run the unfinished ones again" starts a new `POST /api/verilog-eval/runs` request with `repeats: 1` and the deduplicated problem IDs whose status was not `"done"`, using the saved run's `workflowId` and `server`.
