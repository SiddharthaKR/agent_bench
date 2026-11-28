# Phase 5: cheap-first workflow and a project task set (measured)

You work alone; nobody can answer questions. Read `briefs/common.md` (follow its "Test first (TDD)" section), `docs/plan-big-models.md` (Phase 5), `src/workflow.ts`, `src/eval-run.ts`, `src/engine.ts`, `workflows/` (the existing workflow JSON files), `scripts/server_run.sh`, `scripts/deck_numbers.mjs` and `docs/usage.md`. When a choice is not settled here, take the smaller option and list it under "Choices I made" in `docs/rounds/2026-11-28-phase5.md` (write it as you go). Do not commit. Do not touch `config.local.json` or `workflows/workflow-1.json`.

**Rules:**
- **No new dependencies.**
- **Never read held-out VerilogEval traces or answers.**
- **Two other builders are working at the same time:** one on `src/wave/`, `src/regmap/`, `src/tbgen.ts` and `src/command-presets.ts` (readability only), one on saving workflow/eval runs in `src/server/http.ts` and a `run_workflow` tool. Do not edit those files. Keep your code in new files: `src/project-tasks.ts`, `tasks/`, `scripts/project_tasks.ts`, `workflows/cheap-first*.json`.

## 1. Cheap-first workflow

- A new workflow `workflows/cheap-first.json` for VerilogEval and project tasks:
  1. a **raw** step: one model answer, with no agent loop and no tools
  2. a **check** step: compile and simulate against the problem's checks, the same check the existing harness workflow uses
  3. only if the check fails, the existing **agent loop** step, with the failing check text, through `onFail`
- It reuses the existing step types. If the engine lacks something needed (for example, the raw step's answer must be written to the file the check reads), add the smallest engine change, with a test.
- `scripts/server_run.sh` gains `cheap` as a third mode next to `raw` and `harness`. `scripts/deck_numbers.mjs` prints a cheap-first row next to raw and harness for dev, held-out and all, plus the average model calls and seconds per problem, so the speed gain is visible.
- Tests first:
  - a fake model that passes on the first answer makes one model call, and the agent step never runs
  - a fake model that fails first runs the agent step with the check text
  - `deck_numbers` prints the cheap row from a small fixture results file
- **Measuring is for the owner on the servers** (gpt-oss-120b, Qwen 27B, Gemma 26B). Add the exact commands to `docs/usage.md` under "Phase 5: cheap-first". The plan's rule: keep cheap-first as a default only if it beats raw and the plain harness on dev and held-out for that model.

## 2. Project task set

Real changes in the owner's own projects, each with a hidden check, so project work gets a score like VerilogEval.

- **Layout:** `tasks/<project>/<task-id>/`
  - `task.md`: what the user would ask, in plain words, without the answer
  - `task.json`: `{ "project": "pyrpl", "files": ["rtl/red_pitaya_pid_block.v", ...], "check": { "kind": "icarus" | "script" | "vivado", ... }, "seconds": 600 }`
  - `check/`: the hidden check (a testbench and expected values, or a Python/Node script). **It is copied in only after the agent finishes**, so the agent never sees it.
- **Project sources are not copied into this repo.** `task.json` names the files, and the runner copies them from a source folder given on the command line, so the owner's code stays where it is. The paths on this laptop:
  - **PyRPL:** `C:/Users/siddh/Documents/Personal/DUMP/fpga_agent_ws/pyrpl/pyrpl/fpga` (Verilog under `rtl/`)
  - **ZCU208 base:** `C:/Users/siddh/Documents/Personal/Study/ZCU208/RFSoC-PYNQ/boards/ZCU208/base` (`base.tcl`, `build_bitstream.tcl`, `check_timing.tcl`; there is no HDL)
  - Read those folders to write the tasks. Do not modify them.
- **Write 8 PyRPL tasks**, checked with Icarus, with a testbench in `check/` that exercises the change and prints PASS or FAIL. They should be the kind of change the owner would really make, for example:
  - add a saturation flag output to the PID block
  - add a programmable decimation factor to a filter or averager
  - fix a deliberately injected off-by-one in a copied module (the task names the symptom, not the line)
  - add a register to an AXI/sys-bus register map and read it back
  - make a counter width a parameter
  - add a reset to a module that lacks one
  - a sign-extension bug at a width change
  - a trigger hysteresis option

  Check that each task's starting files compile with Icarus (`-g2012`), and that **a reference solution you write** passes the check. Keep that solution in `check/reference/`; the agent never sees it.
- **Write 4 ZCU208 tasks**, checked by `script` (a Node script that parses the edited Tcl), for example:
  - add a GPIO/AXI peripheral at a free address in `base.tcl` without overlapping the existing address map
  - set a clock frequency in the block design
  - make `check_timing.tcl` print WNS/TNS per clock to a file
  - add an option to `build_bitstream.tcl`

  Mark any task that truly needs Vivado as `"kind": "vivado"`. Those are skipped on a machine without `vivado` on PATH, with a clear "skipped: needs Vivado" message.
- **Runner:** `scripts/project_tasks.ts --source pyrpl=<path> --source zcu208=<path> --server <name> --mode raw|harness|cheap [--task id] [--repeats n]`
  1. It copies the task's files into a fresh `runs/project-tasks/<run>/<task>/` folder.
  2. It runs the chosen mode on `task.md`, using the same engine pieces the app uses: the fpga agent, or the cheap-first workflow.
  3. It then copies `check/` in, runs it, and records pass/fail, model calls, seconds and tokens to `results.tsv` with `suite: project`.
  4. `deck_numbers.mjs` prints a project row per mode.
- Tests first:
  - `task.json` validation
  - the runner copies only the listed files
  - the check is not present while the agent runs (a fake agent looks for it and must not find it)
  - every task's reference solution passes its check
  - every task's starting state fails its check, so the tasks are real
  - "vivado" tasks skip cleanly

## Checks

- `npm.cmd install` first (this is a fresh worktree).
- `npx.cmd tsc --noEmit` (root and `web/`).
- `npx.cmd vitest run` with `C:/iverilog/bin` on PATH. The process-tree kill test can flake under load; say if anything else fails.
- `npm.cmd run web:build`.
- **One real run on this PC:** `scripts/project_tasks.ts` in `harness` mode on two PyRPL tasks with the server `local-fast` (Gemma E4B through Ollama at `localhost:11434`). Report pass/fail and seconds. A small model failing is fine; the run must complete and record.
- Report the counts, each new test, and that you saw it fail first.
