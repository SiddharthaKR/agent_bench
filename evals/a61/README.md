# A6.1: direct agent vs factory (offline preparation)

Compares one agent with free choice of steps (direct) against the normal staged runner (factory), both from the same
inventoried clean start of `examples/autonomous/led-pattern`, graded by the same independent A5/A6 procedure.
See `docs/HARNESS-IMPROVEMENT-PLAN.md`, A6.1.

Files
- `protocol.json` frozen design: inputs, SV checker backend, budgets, stopping rule, order (smoke + 3 scored pairs, alternating).
- `driver.ts` trial runner, live guard, lock, freeze, report. `grade.ts` the one grading hook. `mock.ts` dry-run fakes only.

Commands
- Offline check (no network, no Vivado, fake model, fixture reports): `npx tsx evals/a61/driver.ts --mode dry-run [--out <dir>]`
  Proves both arms end to end, the scripted positive control, stale-artifact rejection, evaluator-leak rejection, the watchdog and resume.
  Mock trials are never scored or counted as autonomous.
- Live (needs A4.1 live plan pass, Ollama and Vivado; refuses without `A61_LIVE=1`):
  `A61_LIVE=1 npx tsx evals/a61/driver.ts --mode live --out runs/a61-<tag> --matrix smoke` then `--matrix scored`.
  Holds `runs/.local-model.lock` for the whole batch, health-checks before each trial, freezes revision/digest/settings/tools in
  `protocol.frozen.json` (a changed revision or digest needs a new `--out`; `--allow-dirty` records an uncommitted tree).
  Resumable: complete trials are kept, partial ones are discarded and rerun.
- Summary of an output folder: `npx tsx evals/a61/driver.ts --mode report --out <dir>`

How the arms differ
- Both go through `deliver()` (create_run, requirements, plan, bootstrap, checks, build, rtl, gates, package, clean rebuild, classify).
- Factory: `createModelHooks` (plan, checker and RTL workflows).
- Direct: one `runAgent` session (agent `fpga`, tools from `protocol.json`) in a scratch copy of spec and requirements; it writes
  the plan, `checks/sim_core_tb.sv`, RTL and sim models; the hooks copy only those into the run workspace, where the same
  frozen-check install, gates, package and rebuild apply. Evaluator files are read by the harness only, never copied to either arm.

Results land in `<out>/trials/<id>/result.json` with stage reached, first failure, end reason, label, grade, requests, output tokens, seconds.

Known limit: deliver() passes no abort signal to hooks, so the driver hands its watchdog signal only to createModelHooks and the direct agent; an A6.1 trial cannot interrupt a gate or Vivado run mid-stage. Direct tools are read_file and write_file, the union of the factory stage tool lists (see protocol.json toolsSource).
