# D3 runner and offline replay

No Factory, no Vivado. Real `runAgent` with `agents/fpga`, restricted to read_file, write_file, replace_lines, edit_text, search_code, compile (E adds run_sim).

## Run (one model job at a time; the lead runs these)
    npx tsx evals/d3/run.ts --model <id> --server lmstudio|ollama --configs A,B,C,D,E --cases <ids|all> --lang en|ja --repeat N --out runs/d3/<tag>
LM Studio is `http://127.0.0.1:1234/v1`; Ollama is `http://localhost:11434/v1`; temperature 0.2, `contextTokens` 16384. Before each task the served context is read (`loaded_context_length` / Ollama `num_ctx`); any other value is recorded as infra and the task is skipped (`--skip-context-check` to override). Order is repeat > case > config, strictly sequential. Outputs: `results.jsonl` (one row per task, appended as it finishes), `summary.md`, `traces/`.

    npx tsx evals/d3/replay-offline.ts [--out runs/d3/replay.md]   # deterministic, no model

## Configs
| | editLint | editIntegrity | references in prompt | run_sim |
|---|---|---|---|---|
| A baseline | off | off | no | no |
| B | on | off | no | no |
| C | on | on | no | no |
| D | on | on | top 3 / 500 tokens, each attempt | no |
| E | on | on | yes | yes |
All: `compileAfterEdit`, `errorLibraryHints`, `captureEdits` on; bench folder protected; 3 attempts; same prompt, model, context.

## Loop
Attempt 1 = case report (en/ja) + editable files + public bench note. After each attempt: `runPublic` then `judge`. Stop on judge pass. Retry prompt = same task + public bench first failing line (or "public bench passes but an independent check still fails") + compact diff of the files the attempt changed. Judge text is never used. Only `workspace/` is copied; `sealed/` never is. A model-server failure (`serverFailure`) or judge infra stops the task as `infra`, counted apart from model failures.

## Metrics (row fields)
verdict pass|fail|infra; `firstJudgePassAttempt`; `firstAttemptSuccess`; `publicPass` (last attempt); `publicPassLost` (passed once then failed); `compileCalls` = compile-after-edit checks + compile tool calls; `simCalls` = run_sim calls + one runPublic per attempt; `lintFindings` / `integrityFindings` = tool-result lines starting `Lint:` / `Integrity:` (regexes `LINT_LINE`, `INTEGRITY_LINE` in run.ts; adjust if the feedback prefix differs); `refsDelivered`, `refIds`, `refsUsed` (heuristic: a delivered ref's id/module/name/title appears in the worker's tool-call args/content or final reply; delivered prompt text is excluded); modelCalls; first/last prompt tokens and output tokens summed over attempts; `edits` (successful write_file/replace_lines/edit_text); `wholeFileRewrites` (write_file to an editable file); `linesChanged` (added+removed lines over attempts, from `lineDiff`); per-attempt detail in `attempts`.

## Offline replay
For each `replay/index.json` pair (d2-3-r3 is the verified control, the rest defects) and each case's `sealed/wrong-*` (defect, before = buggy file) and `sealed/refactor-*` (control, before = `sealed/reference/<file>` else buggy): editIntegrity, editLintFindings (real exec, repo lint command) and judge. A row counts as detected when integrity or lint reported anything. Prints detections, false positives on controls, misses, and RAG-retrieved ids/scores for the replay failure texts and case reports.
