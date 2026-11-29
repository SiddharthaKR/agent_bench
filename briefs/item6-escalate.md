# Brief: item 6 — escalate to a bigger model

Read `briefs/common.md` and `docs/plan-big-models.md` item 6 (with its "Decided" line) first. All decisions are approved; follow them exactly. Work in this worktree on its branch. Do not run git commands. TDD. No new packages. You may edit `src/shared/*` for the types this needs. Never touch `config.local.json`.

## Build

1. **Config:** per agent (`agent.json`) and per workflow agent step: `escalate: ["<server name>", ...]`, an ordered list of fallback servers (each a server entry in config, which already names its model). Empty or missing = no escalation.
2. **Gear switch** in the Harness group: "Escalate to a bigger model", **off by default**. Off = never escalate, whatever the lists say. It reaches the server the same way the other Harness switches do.
3. **Rule (decided):** in one agent run, count failed checks: any check tool result with `ok: false` (compile, run_sim, lint, check, judge, timing, project command tools, Vivado commands; reuse the existing list of check tools used for `firstTryPass` in the eval report, plus project command tools). After **2** failed checks, the run switches to the next server in the list that is reachable (a quick models-list request; unreachable or model not loaded → skip it with one log line). It continues with the **full history** (trimmed the usual way). It **stays** on that server to the end of the run. If the list is exhausted, it keeps going on the current one.
4. **Visible:** a feed line "Moved to <server> (<model>) after 2 failed checks"; the trace records the switch; the session/run summary and the eval report show which model finished.
5. Works in chat sessions, workflow agent steps and `npm run agent`.
6. Docs: `docs/HOWTO.md` (set up `escalate`), `docs/GUIDE.md` and `web/src/guide/steps.ts` together.

## Tests

Fake model servers: escalation after the second failed check; skip an unreachable server; switch off → no escalation; list empty → none; stays on the big server after a pass; history passed whole.

## Checks

`npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, `npx.cmd vitest run --testTimeout=90000 --hookTimeout=90000` with `C:/iverilog/bin` on PATH.

Round notes: `docs/rounds/2026-11-29-escalate.md`.
