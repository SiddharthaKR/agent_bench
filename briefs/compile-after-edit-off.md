# Brief: compile after edit, off by default

Read `briefs/common.md`. Work in this folder on the current branch. Do not run git commands. TDD. No new packages. Never touch `workflows/workflow-1.json`, `workflows/tutorial-counter.json`, `config.local.json`, `autoresearch/`, `workflow-tutorial/`.

Owner's decision (2026-11-29), after a measurement (E4B, VerilogEval dev: 25 of 39 without, 22 of 39 with, no time saved): compile after every edit is **off by default everywhere**, and the gear switch turns it **on**.

Today the gear switch can only turn it off (`options.compileAfterEdit !== false && compileAfterEditEnabled(id, agentFile.compileAfterEdit)`, with `fpga` on by default). Change to:

- `compileAfterEditEnabled(id, fileValue, globalValue)` in `src/tools/compile_settings.ts`:
  - `globalValue === false` → off;
  - `globalValue === true` → `fileValue ?? (id === "fpga")` (gear on: fpga compiles after edit unless its agent.json says false);
  - `globalValue === undefined` (CLI, eval runs, scripts) → `fileValue ?? false`.
- Pass the global value from `src/agent.ts` and `src/session.ts` (and anywhere else it is used, e.g. workflow runs in `src/engine.ts`).
- Gear default in `web/src/settings.tsx`: `compileAfterEdit: false`; help text says "Off by default; it did not help in a quick measurement."
- `src/agent-store.ts` shows `fileValue ?? false`.
- Update tests (`web/src/settings.test.ts`, `test/agent-store.test.ts`, `test/agent.test.ts`, `test/harness-switches.test.ts`, `test/session.test.ts`) for the new defaults, and add tests for the three global cases.
- `docs/GUIDE.md` / `web/src/guide/steps.ts` if they describe the default.

Checks: `npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, `npx.cmd vitest run --testTimeout=90000 --hookTimeout=90000` with `C:/iverilog/bin` on PATH. Round notes: append "Off by default" to `docs/rounds/2026-11-29-digest-editcheck.md`.
