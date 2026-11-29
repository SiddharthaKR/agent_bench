# Evals page implementation plan

> Implement sequential integration with small parallel subtasks. The owner requested unattended execution and adding the existing evaluations to the app.

**Goal:** One Evals sidebar view exposes VerilogEval, RTLLM, CVDP, repository/project tasks and results.

**Architecture:** Keep the optional evaluation plugin. Reuse VerilogEval's existing panel/API and run the existing benchmark scripts as managed jobs for the other suites. Core App owns navigation only; evaluation-specific types, runners, routes, UI and tests live under examples/eval. No dependencies or dataset downloads.

**Decisions:** Use an in-app runner, rather than command snippets, because the owner asked to add the evaluations to Evals. Show all four suites, even with missing prerequisites; disable Run with concrete setup issues. Use only options the existing runners support: custom workflows on VerilogEval, raw/harness for RTLLM/CVDP, raw/harness/cheap for project tasks. Project tasks operate on copied sources. Do not run evaluation batches automatically or inspect held-out judging code.

- [x] Add suite catalog/prerequisite discovery and validated job requests.
- [x] Add managed runner jobs with bounded logs, persisted history, Stop process-tree cleanup and restart-interrupted state.
- [x] Add routes: GET /api/evals/catalog (root/source query options), GET/POST /api/evals/runs, GET /api/evals/runs/:id, POST /api/evals/runs/:id/stop. Reuse existing VerilogEval routes.
- [x] Add EvalsScreen with suites, VerilogEval workflow selection, benchmark options, live logs/polling, run history and existing Results view.
- [x] Add Evals navigation; migrate remembered Results view to Evals. Keep running screens mounted across navigation and preserve plugin-free builds.
- [x] Verify fake-process execution/validation/cancellation/history; UI render behavior; optional-plugin isolation; root/web types/build; desktop UI prerequisite and navigation checks. Used a synthetic CVDP fixture and a one-task RTLLM UI smoke run, without a full benchmark batch.

Contract: examples/eval/src/dashboard-types.ts. Artifact and history paths must remain inside the app runs directory. Commands use fixed executables/argument arrays; no concatenation of user input into shell commands. CVDP output must be unique per job; preserve existing CLI defaults for non-dashboard callers.
