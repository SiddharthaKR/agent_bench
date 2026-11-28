# Evaluation report

## Choices I made

- Write generated reports to `<repo>/runs/reports/<time>/` by default even when `--root` points at another runs folder (such as `../Harness/runs`), so reading external runs never writes into them.
- Group default "newest run" selection by `suite × server × mode` using run folder ID (timestamp prefix) and `when` timestamp.
- Reuse `parseProblems` from `web/src/work/problems.ts` and `lineHint` from `src/tools/compile.ts` for first-error extraction and hints.
- Classify "fixed by the loop" from `trace.jsonl` when a failing check tool call (`compile`, `run_sim`, `check`, `judge`, `lint`, `sim`) is followed by a passing check tool call and the task passes.
- Detect failure categories with ordered regex rules over the combined error text and answer code, and render the 10-line code window with `±5` lines around the error line (clamped to file bounds).

## Part 2: FPGA Horizons metrics (2026-11-28)

- Recorded `ttftMs`, `genTokPerSec`, `stopReason`, and `runaway` (when `stopReason` is `length` or `max_tokens`) on `response` trace events in `src/model.ts` (`createStreamFn`), and exposed optional `ttftMs`, `genTokPerSec`, `stopReason`, `runaway` on `TraceRow` in `src/shared/trace.ts` and `src/traces.ts`. (Leaving `createStreamFn` in `src/model.ts` as the single place where model HTTP streams are read and `response` trace events are written keeps `agent.ts` and `session.ts` consistent without duplicating stream timing logic.)
- Defined `firstTryPass` as `pass && (mode === "raw" || trace.firstCheckOk !== false)`, where `firstCheckOk` is the `ok` status of the first check tool result (`compile`, `run_sim`, `check`, `judge`, `lint`, `sim`) in the trace.
- Aggregated per-task `ttftS` (median of call `ttftMs / 1000`) and `genTokPerSec` (median across calls), and summary `medianTtftS`, `medianGenTokPerSec`, `tokPerPass` (total output tokens ÷ passing tasks, `undefined` / `"n/a"` when 0 passes), `meanTokPerPassAttempt`, `runaways`, and `flipCount` / `flippedTasks` (tasks with >1 repeat having both passing and failing attempts, listed in a collapsible `<details>` block under the summary).
- Added `ttft_s`, `gen_tok_s`, `first_try_pass`, and `runaway` to the HTML per-task table and `tasks.csv`, and added `1st-try Δ` and `Tok/pass ×` to the raw-vs-harness delta table.
- Tolerated old traces without the new fields by keeping them `undefined` and rendering `"n/a"` in HTML.
