# Move all evaluation into `examples/eval/`, so the core app stands alone

You work alone; nobody can answer questions. Read `briefs/common.md` (TDD section) and `docs/plan-big-models.md`. Notes go in `docs/rounds/2026-11-28-eval-move.md`. Do not commit. Do not touch `config.local.json` or `workflows/workflow-1.json`.

**Why:** the owner decided that all evaluation (benchmarks, reports, hardware performance) is an example of his current task, not part of the product. The core app (editor, sessions, agent, tools, skills/MCP, workflows, terminal, calculators, git option, desktop app) must stand alone.

**The rule that defines done:** delete `examples/eval/`, and the core still passes `npx tsc --noEmit` (root and `web/`), `npx vitest run` and `npm run web:build`, and the app starts with every core feature working. Prove it in a scratch copy: run those checks with the folder removed, then restore it.

## What moves into `examples/eval/`

Find every evaluation piece with grep. It includes at least:

- **Scripts:**
  - `scripts/server_run.sh`, `scripts/deck_numbers.mjs`, `scripts/verilog_eval_*`
  - `scripts/project_tasks.ts`, `scripts/bench/*`, `scripts/report/*`, `scripts/perf/*`
  - `scripts/ar_run.sh`, `scripts/cold_tb.sh`
  - any other eval-only script, such as the autoresearch runners
- **Modules:**
  - `src/eval-run.ts`, `src/results.ts` (if eval-only)
  - `src/project-tasks.ts`, `src/bench/*`, `src/report/*`
- **Data:**
  - `tasks/` (project tasks)
  - `evals/`, `evals-external/`, `evals-ref/` (check each is eval-only)
  - the eval workflows in `workflows/`: VerilogEval ones, `cheap-first.json`, `llm-perf.json`
- **Their tests.**
- **Docs:** the eval sections of `docs/usage.md` move to `examples/eval/README.md`. `docs/usage.md` keeps one line pointing there.
- **Clones:** `external/` stays where it is, git-ignored. `examples/eval` scripts default to `<repo>/external` and accept `--root`.

## The seams the core keeps (small and generic, no eval words)

- **Workflow step types:** `judge` and `raw` steps exist only for VerilogEval. Move their handling into the example, through a generic **step-runner hook**. The engine already takes `runSpecial` in `WorkflowDeps`; make that the documented extension point. The core then knows "agent" and "command" steps, plus "special steps handled by a plug-in if one is registered", and without a plug-in a special step fails with "This step type needs the eval example". Keep the workflow JSON format unchanged, so the owner's workflows still load.
- **Server routes and screens** that exist only for evaluation (eval runs, the Results screen, VerilogEval problem lists, saved eval runs from the last stage): move them behind a **plug-in registration**. The example exports `registerEval({ routes, screens })`, which the server and web app call only if `examples/eval` is present. Use a dynamic import guarded by an existence check, or a build-time optional import that Vite tolerates when missing; pick the simpler one that keeps `web:build` working with the folder deleted.
  - Without the plug-in, those rail buttons and routes simply don't appear.
- **Trace fields:** the model-call fields (`ttftMs`, `genTokPerSec`, `stopReason`) are generic tracing and stay in the core.
- **Tools:** the `calc_*`, wave, regmap and tb tools are core tools, not evaluation. They stay.

## How

- Move with `git mv` where possible, so history is kept.
- Fix the imports and paths. Scripts inside the example use paths relative to the repo root (found from their own location).
- Tests move next to the code they test (`examples/eval/test/`), and the root `vitest` config must still pick them up when the folder exists.
- **Behaviour is unchanged when the example is present:** all eval commands work exactly as before from their new paths.
- Update every doc and command reference to the new paths. That includes:
  - `examples/eval/README.md`, which holds every command for VerilogEval, project tasks, RTLLM, CVDP, the report and the perf workflow, each per model (`mac-gptoss`, `mac-qwen`, `office`) and mode
  - `docs/plan-big-models.md`'s "To run on the servers later" section
- Add a short `examples/README.md`: "examples are task-specific add-ons; deleting a folder here never breaks the app".

## Tests first

- **Core without the example:** a test runs the core's tsc, vitest (the core tests only) and the web build against a temporary copy of the repo without `examples/eval`. Mark it slow if needed, but keep it in the suite, because it is the rule that defines done.
- **Plug-in present:** the eval routes and the Results screen register, and the existing eval tests pass from their new place.
- **Special step without the plug-in:** a clear error, not a crash.

## Checks

- `npx.cmd tsc --noEmit` (root and `web/`).
- `npx.cmd vitest run` with `C:/iverilog/bin` on PATH. The process-tree kill test can flake under load; say if anything else fails.
- `npm.cmd run web:build`.
- **Both ways:** run them with the example present, and with it removed (in a scratch copy).
- **One real run from the new paths:** VerilogEval cheap-first on 2 dev problems with `local-fast`, and the report with `--no-heldout-details`.
