# Evaluation report, part 2: the FPGA Horizons metrics

You work alone. You built `scripts/report/eval_report.mjs`, `src/report/*` and `test/eval-report.test.ts` in this worktree; continue there. Same rules as `briefs/eval-report.md`: TDD, no new dependencies, and never open held-out VerilogEval details (use fixtures and dev problems, and `--no-heldout-details` for real runs). Do not commit. Write notes in `docs/rounds/2026-11-28-eval-report.md`.

An FPGA lab benchmark of local models (FPGA Horizons, November 2026) reports columns we should have too. Add them.

## 1. Record what is missing, in the agent's trace

These go in `src/agent.ts` (the trace writing for each model call), with the trace type in `src/shared/trace.ts`. Keep the change small.

- **ttftMs:** time from sending a model request to the first streamed token (text or thinking). The pi-ai stream gives events; take the first one.
- **genTokPerSec:** output tokens ÷ (end time − first token time) for that call.
- **stopReason:** for each call, as the provider reports it. Mark **runaway** when it is `length` / max tokens, meaning the answer was cut off at the token ceiling.

Old traces without these fields must still load: the report shows "n/a".

Tests:
- a fake streaming model with set delays gives the expected ttft and tok/s within tolerance
- a `length` stop is recorded
- old trace fixtures still parse

## 2. New report columns

**Summary (per suite × server × mode):**
- **TTFT** (median, s) and **Gen tok/s** (median), replacing the cruder Tok/s
- **1st try**: passes where the first answer, before any repair, already passed. In raw mode this equals Passed. In harness and cheap modes it is the first check step's result.
- **After repair**: final passes (the existing Passed). "Fixed by loop" stays as the difference, with the count and %.
- **Tok / pass**: total output tokens ÷ number of passing tasks (tokens per passing module, the fair way to rank models).
- **Mean tok / pass attempt**: mean output tokens of passing attempts only.
- **Runaways**: attempts with a `length` stop.
- **Flips**: tasks with more than one repeat that passed in some repeats and failed in others (run-to-run stability). Give the count, and list the tasks in a collapsible block under the summary.

**Per-task:** add `ttft_s`, `gen_tok_s`, `first_try_pass` and `runaway` columns, in both the HTML and `tasks.csv`.

**Raw-vs-harness delta row:** also show the 1st-try delta and the Tok / pass ratio.

Tests (fixtures only):
- first-try vs after-repair from a fixture trace with a failing check then a passing check
- tokens per passing module, including the case where 0 passes shows "n/a"
- flips across 3 repeats
- runaway counting
- the CSV has the new columns
- old traces show n/a

## Checks

- `npx.cmd tsc --noEmit` (root and `web/`).
- `npx.cmd vitest run` with `C:/iverilog/bin` on PATH.
- **One fresh real run** to fill the new fields: 2 dev VerilogEval problems in harness mode on `local-fast` (`SERVER=local-fast bash scripts/server_run.sh dev harness -n 2 -r 1`, with a junction or `--root` to `../Harness/external` for the dataset).
- Then the report with `--no-heldout-details`. Paste its summary rows.
