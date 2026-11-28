# Hardware and serving performance: Mac Studio vs the A100 server (a separate workflow, not harness code)

You work alone; nobody can answer questions. Read `briefs/common.md` (TDD section), `config.json` (the server entries), `workflows/` (the existing JSON workflows and their command steps) and `src/workflow.ts` (how command steps run). Notes go in `docs/rounds/2026-11-28-perf.md`. Do not commit. Do not touch `config.local.json` or `workflows/workflow-1.json`.

**What this is:** the owner wants to measure how well each machine serves models: the **Mac Studio** (`mac-gptoss`, `mac-qwen` at 172.20.1.187, LM Studio) and the **A100 server** (`office` at 172.20.1.126, LM Studio). This is about the hardware and serving, **not** about the harness.

**Keep it fully separate:**
- New files only, in `scripts/perf/`, plus one workflow `workflows/llm-perf.json` made only of **command steps**, with no agent steps and no model-judging.
- **No changes** to `src/` and no new agent tools.
- No new npm dependencies (Node's built-in `fetch`).

## 1. `scripts/perf/llm_perf.mjs --server <name> [--server <name> ...] [--quick]`

It reads each server's base URL and model from `config.json` (and `config.local.json` if present, using the same merge the app uses; reuse its loader if it can be imported without side effects). Then it runs these measurements, each **3 times** (1 with `--quick`), and reports the median and p90.

1. **Time to first token (TTFT)** for a short prompt (about 50 tokens in), streaming.
2. **Decode speed (generation tok/s):** a fixed prompt asking for a long answer, with `max_tokens` 1024. Speed = output tokens ÷ (last token time − first token time). Use the server's `usage` when it reports one, otherwise count stream chunks and say "approx".
3. **Prefill speed (prompt processing tok/s) at growing context:** prompts of about 1k, 8k, 32k and 64k tokens (built from a fixed filler text, with the size checked from `usage.prompt_tokens`). Measure TTFT at each size and work out prompt tok/s = prompt tokens ÷ TTFT.
   - Skip sizes above the server's loaded context, which LM Studio's `GET /api/v0/models` reports as `loaded_context_length`, or `contextTokens` in the config. Say which sizes were skipped and why.
4. **Concurrency:** 1, 2 and 4 parallel requests of test 2. Report total tok/s and per-request tok/s, so it shows whether a machine can serve two agents at once (relevant to "Try on both").
5. **Model info, when available:** LM Studio `GET /api/v0/models` gives the model id, quantisation, architecture and loaded context. Record whatever comes back.
6. **Optional GPU stats** (best effort, never fatal):
   - with `--ssh office=user@172.20.1.126`, run `nvidia-smi --query-gpu=name,memory.used,memory.total,utilization.gpu,power.draw --format=csv` before and during test 4
   - for the Mac, `--ssh mac=user@172.20.1.187` runs `sysctl -n machdep.cpu.brand_string hw.memsize`; `powermetrics` needs sudo, so only mention it
   - without `--ssh`, skip with a note. **Never store passwords**: key-based ssh only.

**Robustness:**
- Every request has a timeout of 3600 s; the owner wants full performance and does not care about time.
- A failed test is recorded with its error, and the rest go on.
- Temperature 0, and the same prompts for every server, so the machines are compared fairly.

**Output:** `runs/perf/<time>/`
- `results.json` (all raw numbers)
- `results.csv` (one row per server × test × size × concurrency)
- `report.md`: a side-by-side table with **one column per server** and rows for TTFT, decode tok/s, prefill tok/s at each size, concurrency 1/2/4 totals, model, quantisation, context, and GPU memory/power when known
- `report.html`: the same table plus two simple inline SVG bar charts (decode tok/s per server, and prefill tok/s against context size per server), with no external requests

## 2. `workflows/llm-perf.json`

- A command-only workflow the owner can run from the Workflows tab.
- Step 1: run `llm_perf.mjs` with the servers to compare (default `mac-gptoss mac-qwen office`, editable in the workflow's vars).
- Step 2: print `report.md` to the run log.
- Note in its description that it measures hardware and serving, not the harness.

## 3. Tests first (no real server needed)

- A tiny fake OpenAI-compatible streaming server inside the test, on `127.0.0.1` with a random port, with set delays and token counts:
  - TTFT and decode tok/s come out within tolerance
  - prefill tok/s from `usage.prompt_tokens` ÷ TTFT
  - sizes above the loaded context are skipped
  - concurrency totals
  - a failing test is recorded while the others continue
- The CSV and report.md have one column per server.
- The HTML escapes any text that came back from the server.
- `workflows/llm-perf.json` passes `validateWorkflow` and has only command steps.

## Checks

- `npm.cmd install` first (this is a fresh worktree).
- `npx.cmd tsc --noEmit`.
- `npx.cmd vitest run` with `C:/iverilog/bin` on PATH.
- **One real run on this PC:** `node scripts/perf/llm_perf.mjs --server local-fast --quick` (Ollama on localhost; Ollama lacks LM Studio's `/api/v0`, so check that is skipped cleanly). Paste the report.md table.
- In `docs/usage.md`, add a section "Hardware performance (Mac vs A100)" with the exact commands, including `--ssh`, and a note that it is separate from the harness benchmarks.
