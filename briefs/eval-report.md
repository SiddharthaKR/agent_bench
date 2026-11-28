# One evaluation report for every benchmark, with failure details (where the AI went wrong)

You work alone; nobody can answer questions. Read `briefs/common.md` (follow its "Test first (TDD)" section), `scripts/deck_numbers.mjs`, `scripts/verilog_eval_report.mjs`, `scripts/bench/report.mjs`, `src/bench/rtllm.ts`, `scripts/project_tasks.ts`, `src/eval-run.ts`, `src/traces.ts` and `src/shared/trace.ts` (what a trace holds), and `docs/usage.md`. Look at real run folders under `runs/verilog-eval*`, `runs/bench/rtllm`, `runs/project-tasks` and `runs/bench/cvdp`, **dev problems only**, to learn the file shapes. When a choice is not settled here, take the smaller option and list it under "Choices I made" in `docs/rounds/2026-11-28-eval-report.md`. Do not commit. Do not touch `config.local.json` or `workflows/workflow-1.json`.

**Rules:**
- **Never open, read or print held-out VerilogEval traces, answers or failure details yourself.** The report may include them for the owner, but your tests and checks must use fixtures and dev problems only. The held-out problem list is in the existing split code (`splitProblems`).
- **No new dependencies.**
- **Another builder is working on saved runs** in `src/server/http.ts`, `src/workflow.ts` and the Workflows screen. Do not edit those. Put your code in `scripts/report/` and `src/report/`, plus a section in `docs/usage.md`.

## What to build: `node scripts/report/eval_report.mjs`

It collects results from all suites and writes one self-contained **HTML report**, plus a **CSV** of the per-task rows: `runs/reports/<time>/report.html` and `tasks.csv`.

- **Choosing runs:** by default, the newest run of each suite × server × mode. Flags:
  - `--suite verilog-eval|rtllm|project|cvdp` (repeatable)
  - `--server <name>` (repeatable)
  - `--mode raw|harness|cheap` (repeatable)
  - `--run <folder>` (repeatable, explicit)
  - `--since <date>`
  - `--no-heldout-details`, which leaves held-out failure details out. Use it to share the report or to check it yourself.

## 1. Summary table: one row per suite × server × mode

- suite, server, model, mode, runs (repeats)
- passed / total and %, and pass@1 averaged over repeats
- the failure breakdown, as counts:
  - **compile**: the code did not compile
  - **mismatch**: it compiled, and simulation or the check failed
  - **timeout**
  - **no-answer**: an empty or missing file, or no code block
  - **limit**: the tool/turn limit
  - **other**
- seconds: mean, median and p95
- model calls (mean), tool calls (mean), tokens in and out (mean), tokens/s (mean), when recorded
- **fixed by the loop**, harness and cheap modes only: tasks whose first check failed and that passed in the end. Find it from the trace (a failing check step followed by a passing one). Show it as a count and as a % of passes.
- **Side-by-side:** for each suite and server, a raw-vs-harness delta row (+/− passes, × time).

## 2. Per-task table

- suite, task, level (dev / held-out / n/a), server, model, mode, attempt
- pass, failure type, first error (`file:line: message`, shortened to 160 characters)
- seconds, model calls, tool calls, tokens in and out, and repair rounds (how many check→fix cycles)
- Sortable by clicking a column header (a small inline script) and filterable by suite, mode and failure type (inline selects).
- `tasks.csv` has the same columns.

## 3. Failure details: where the AI went wrong

One collapsible card per failed task, opened from its row:
- **Error:** the first compile error or failing check line, plus the hint text if the harness matched one.
  - Reuse the existing parsers (`parseProblems` and the compile hints) to find `file:line`.
- **Code at the error:** the final answer file with **10 lines around the error line**, numbered, with the error line highlighted. Show the whole file collapsed below it.
- **Mismatch details:** for simulation failures, the first failing line from the testbench output. For VerilogEval, that is "Mismatches: N in M samples" and the first mismatching output name if printed; for RTLLM, the testbench's error lines; for project tasks, the check's FAIL lines. If an output signal is named, highlight the lines in the answer that assign it (the regex `(assign\s+NAME|NAME\s*<?=)`).
- **What the agent tried:** in harness mode, a compact list of the trace's steps (tool, target, ok/fail, one line each) and the number of repair rounds.
- A link to the trace folder.
- **A category tag**, by rules, so failures can be counted by kind. Detected from the error text and the code; each rule has a test:
  - width truncation, e.g. a shift by the width
  - missing default in a case
  - latch inferred
  - blocking vs non-blocking in a clocked block
  - reset polarity
  - wrong port name
  - undeclared signal
  - syntax
  - off-by-one in a counter compare
  - timeout
  - other

  A **"Top failure kinds"** table per suite × mode sits under the summary.

## 4. Look and size

- One HTML file, no external requests (fonts as a system stack), dark and light via `prefers-color-scheme`, readable on a laptop.
- It follows the app's palette: olive accent; green for pass, amber for warnings, red for fail.
- Code shown in `<pre>` with HTML-escaping. **Never inject raw model output as HTML** (a test checks that `<script>` in an answer is escaped).
- Cap: at most 400 failure cards, newest first, with a count of the rest. File size stays under 15 MB.

## 5. Tests first (fixtures only, never held-out data)

- reading each suite's result shape (fixture folders for VerilogEval, RTLLM, project and CVDP `report.json`)
- the failure type classification
- each category rule
- first error line extraction from compile logs (Icarus and Verilator shapes)
- the 10-line code window with the highlight
- the signal-assignment highlight
- "fixed by the loop" from a fixture trace
- `--no-heldout-details` leaves no held-out failure card in the HTML
- HTML escaping
- the CSV columns

## Checks

- `npm.cmd install` first (this is a fresh worktree; link or point `--root` at `../Harness/runs` for real runs).
- `npx.cmd tsc --noEmit` (root and `web/`).
- `npx.cmd vitest run` with `C:/iverilog/bin` on PATH. The process-tree kill test can flake under load; say if anything else fails.
- **One real report** from this PC's existing runs in `../Harness/runs`, with `--no-heldout-details`. Report the summary rows it printed and where the HTML is. Open it only with `--no-heldout-details`.
- In `docs/usage.md`, add "Evaluation report" with the commands, including the per-model ones for `mac-gptoss`, `mac-qwen` and `office`.
