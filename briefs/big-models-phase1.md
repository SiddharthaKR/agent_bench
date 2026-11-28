# Phase 1: model profiles for big local models

You work alone; nobody can answer questions. Read `briefs/common.md`, `HANDOFF.md` and `docs/plan-big-models.md` first. When a choice is not settled here, take the smaller, more conservative option and list it under "Choices I made" at the end of `docs/rounds/2026-11-28-phase1.md` (write that report). Do not commit; do not touch `config.local.json`, `runs/`, `codex_handoff.md`. No model server is reachable from this PC: do not run scoring scripts against a model.

Background: Agent Bench was tuned for Gemma 4 E4B (4B). The office now runs gpt-oss-120b and a Qwen 27B model on a Mac Studio (LM Studio, OpenAI-compatible), and Gemma 4 26B on 172.20.1.126 (LM Studio). On 26B the harness lost about 32 problems per run to the 120 s limit, because every model shares one time limit.

## 1. Per-server settings (profile)

In `src/config.ts` and its type, a server entry may also have:

- `seconds`: default time limit per task for that server.
- `maxTokens`: reply cap sent as `max_tokens`. Check what `src/model.ts` already does with `maxTokens` (8192 today) and make the server value override it.
- `contextTokens`: the model's context size; used wherever the harness trims or budgets context today (find it in `src/context.ts`). If no budget uses it, add only the field and its plumbing, and say so.

Rules:
- An explicit `-t` (or the app's time field) always wins. With no `-t`, the server's `seconds` is used, then the existing default.
- Apply the same in `scripts/verilog_eval.sh`, `verilog_eval_raw.sh`, `verilog_eval_report.mjs`, `scripts/server_run.sh` (its `SECONDS_PER_PROBLEM` default must become "use the server's value" when not given), `src/eval-run.ts` and the CLIs.
- `local.servers` in `config.local.json` still overrides per field (already done in `loadConfig`).

## 2. Server entries in `config.json`

Add, next to `office`:
- `mac-gptoss`: baseUrl `http://SET-MAC-STUDIO-ADDRESS:1234/v1`, model `SET-THE-LM-STUDIO-MODEL-ID`, temperature 0.2, `seconds` 300, `maxTokens` 16384, `extra` `{ "reasoning_effort": "medium" }`.
- `mac-qwen`: same address placeholder, model placeholder, temperature 0.2, `seconds` 300, `maxTokens` 16384.
- `office`: add `seconds` 300.

## 3. Reasoning output of gpt-oss and Qwen

- gpt-oss through LM Studio returns reasoning in `reasoning` or `reasoning_content`; Qwen may return `<think>...</think>` inside the content. Make sure: tool calls are still parsed when a `<think>` block comes first; the `<think>` text is moved to the reasoning field (shown in traces, never sent back to the model, as `src/model.ts` already does for `reasoning`); raw scoring (`verilog_eval_raw.sh` path) strips it before extracting code.
- Add unit tests with recorded-style replies: gpt-oss with a reasoning field plus a tool call; Qwen with `<think>` then a tool call; Qwen with `<think>` then a raw answer.

## 4. Reports

`scripts/deck_numbers.mjs` and the `--compare` totals: add the 95th-percentile seconds and the mean tool calls per problem (from each result's trace metrics if present; otherwise leave the column out and say so).

## 5. Docs

`docs/usage.md`: a short section "Choosing the model server" listing `office`, `mac-gptoss`, `mac-qwen` and how to fill the address and model IDs in `config.local.json` on the server (use `scripts/server_setup.sh` if it can take the server name; if not, add a `SERVER` value to it).

## Checks

`npx.cmd tsc --noEmit` (root and `web/`), `npx.cmd vitest run`, `bash scripts/check_evals.sh`, `node scripts/verilog_eval_report.mjs --self-test` if that flag exists, `npm.cmd run web:build`, `bash -n` on every changed shell script. All must pass; report the counts.
