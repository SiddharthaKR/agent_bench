# Round notes: Vivado log digest, and compile after every edit

## What was built

### Part 1: Compile after every edit
- Added `src/tools/compile_settings.ts` (`compileAfterEditEnabled`, default on for `fpga`, off for other agents, augmenting `AgentDetail` and `AgentUpdate` in `src/shared/agents.ts`).
- Added `src/tools/edit_compile.ts` (`compileAfterEdit`), which runs `compileFiles` on the workspace's non-testbench `.v` / `.sv` design files whenever a file-writing tool (`write_file`, `replace_lines`, `tb_skeleton`, `tb_checks`, `regmap_generate`) saves a `.v`, `.sv`, `.vh`, or `.svh` file. Skips when no design files exist yet (such as testbench-only saves) or when `commands.compile` is empty.
- Wired `compileAfterEdit` into `afterToolCall` in `src/agent.ts` and `src/session.ts` so the reply appends `Compile: PASS` or `Compile: FAIL` with `compileFiles`'s trimmed errors and line hints, and `trace.jsonl` records it in the tool result.
- Updated `uncompiled` tracking in `src/agent.ts` so passing edit-compiles satisfy the "a run cannot end on a design that was never compiled" final check, while failing edit-compiles keep the file uncompiled.
- Added the "Compile after every edit" checkbox on the Agents screen (`web/src/agents/AgentsScreen.tsx`, `web/src/agents/logic.ts`, `src/agent-store.ts`) and the "Allow compile after edit" switch (`compileAfterEdit: false`) on workflow agent steps (`src/workflow-settings.ts`, `web/src/workflows/StepCard.tsx`, `src/engine.ts`, `src/index.ts`).

### Part 2: Vivado log digest
- Added `src/tools/xilinx_digest.ts` (`detectXilinxTool`, `isXilinxCommandOrOutput`, `digestXilinxLog`) for `vivado`, `vitis`, `vitis_hls`, `v++`, `xsim`, `xelab`, `xvlog`, `xvhdl`, `xsct`, `xsdb`, and `make`/scripts whose output contains Vivado banners or `ERROR: [` / `CRITICAL WARNING: [` lines.
- When output exceeds 80 lines (today's trimming limit) and the setting is on, writes the full output to `.agentbench/logs/<tool>-<timestamp>.log` and returns a header line (exit code/timeout, log path, counts of ERROR / CRITICAL WARNING / WARNING), deduplicated `ERROR:`, `CRITICAL WARNING:`, assertion (`Assertion`, `$error`, `$fatal`, `FAIL`), and timing (`WNS`, `TNS`, `WHS`, `THS`, `Timing constraints are not met`) lines with 2 lines before and 3 after (capped at 60 lines), plus the last 10 lines. Falls back to last-80-lines trimming plus the log path if no such lines match.
- Wired `digestXilinxLog` into `src/tools/run_shell.ts` and `src/project-tools.ts`.
- Added the "Vivado log digest" switch (default on) in `web/src/settings.tsx` and passed it through `web/src/work/WorkScreen.tsx`, `web/src/workflows/WorkflowsScreen.tsx`, `src/server/http.ts`, `src/engine.ts`, `src/session.ts`, and `src/agent.ts` via module augmentation in `src/workflow-settings.ts`.
- Added hand-written fixture logs in `test/fixtures/xilinx-logs/` (`synth-critical.log`, `impl-timing.log`, `xsim-assert.log`, `xvlog-syntax.log`) and tests in `test/xilinx-digest.test.ts`.

### Docs
- Updated `docs/GUIDE.md`, `web/src/guide/steps.ts`, and `docs/HOWTO.md`.

## Decisions to confirm
- **Shared files constraint:** To respect `briefs/common.md` ("Do not edit shared files (`src/shared/*`, `src/types.ts`, `web/src/App.tsx`, `web/src/api.ts`, `web/src/theme.css`, `package.json`)"), `compileAfterEdit` on `AgentDetail`/`AgentUpdate` and `vivadoLogDigest` on `CreateSessionRequest`/`RunWorkflowRequest` were added via TypeScript `declare module` augmentations in `src/tools/compile_settings.ts` and `src/workflow-settings.ts`.
- **Save reply format on compile failure:** Appends `Compile: PASS` on pass and `Compile: FAIL\n<compileFiles output>` on fail; `write_file` / `replace_lines` remains `ok: true` because the file was saved, while `uncompiled` retains the file until a compile passes.
- **Testbench-only saves when a design already exists:** Compiling all non-testbench `.v`/`.sv` design files in the workspace means a testbench save when no design exists yet adds nothing, whereas saving a testbench (or `.vh` header) after the design exists compiles the design.
- **Existing `test/agent.test.ts` final-check tests:** The four pre-existing tests that specifically exercise `agent.ts`'s `Final check` retry loop when a model forgets to compile now pass `compileAfterEdit: false` so they continue testing the final-check fallback.

## Checks
- `npx.cmd tsc --noEmit`: passed (exit code 0)
- `npx.cmd tsc --noEmit -p web/tsconfig.json`: passed (exit code 0)
- `npm.cmd run web:build`: passed (exit code 0)
- `npx.cmd vitest run --testTimeout=60000 --hookTimeout=60000` (with `C:/iverilog/bin` on `PATH`): 156 test files passed, 1094 tests passed.
- Real Vivado `xvlog` check (`C:/AMDDesignTools/2025.2/Vivado/bin/xvlog.bat` on 45 valid files + `bad.v` with a deliberate syntax error via `runShell`):
  ```
  Exit code: 1 | log: .agentbench/logs/xvlog-20261129-081615.log | 2 ERROR, 0 CRITICAL WARNING, 0 WARNING
  INFO: [VRFC 10-2263] Analyzing Verilog file "C:/Users/siddh/AppData/Local/Temp/xvlog-check-NJH3lO/bad.v" into library work
  INFO: [VRFC 10-311] analyzing module bad
  ERROR: [VRFC 10-4982] syntax error near ';' [C:/Users/siddh/AppData/Local/Temp/xvlog-check-NJH3lO/bad.v:2]
  ERROR: [VRFC 10-8530] module 'bad' is ignored due to previous errors [C:/Users/siddh/AppData/Local/Temp/xvlog-check-NJH3lO/bad.v:1]
  --- last 10 lines ---
  INFO: [VRFC 10-2263] Analyzing Verilog file "C:/Users/siddh/AppData/Local/Temp/xvlog-check-NJH3lO/m42.v" into library work
  INFO: [VRFC 10-311] analyzing module m42
  INFO: [VRFC 10-2263] Analyzing Verilog file "C:/Users/siddh/AppData/Local/Temp/xvlog-check-NJH3lO/m43.v" into library work
  INFO: [VRFC 10-311] analyzing module m43
  INFO: [VRFC 10-2263] Analyzing Verilog file "C:/Users/siddh/AppData/Local/Temp/xvlog-check-NJH3lO/m44.v" into library work
  INFO: [VRFC 10-311] analyzing module m44
  INFO: [VRFC 10-2263] Analyzing Verilog file "C:/Users/siddh/AppData/Local/Temp/xvlog-check-NJH3lO/bad.v" into library work
  INFO: [VRFC 10-311] analyzing module bad
  ERROR: [VRFC 10-4982] syntax error near ';' [C:/Users/siddh/AppData/Local/Temp/xvlog-check-NJH3lO/bad.v:2]
  ERROR: [VRFC 10-8530] module 'bad' is ignored due to previous errors [C:/Users/siddh/AppData/Local/Temp/xvlog-check-NJH3lO/bad.v:1]
  ```

## What was not checked
- Interactive browser rendering of the Agents screen, Workflow step card, and Settings gear menu in a live browser (covered by TypeScript checks, `web:build`, and `web/src/settings.test.ts` SSR markup assertions).
- `g++ -fsyntax-only` in `test/starters.test.ts` (skipped because `g++` is not on `PATH`).

## Switches moved to settings
- Moved all four harness switches (`ipPins`, `compileAfterEdit`, `vivadoLogDigest`, `gtkwaveButton`, all default on) into one **Harness** group in `web/src/settings.tsx`.
- Removed the per-agent "IP pins up front" and "Compile after every edit" checkboxes from `web/src/agents/AgentsScreen.tsx` and the per-step "Allow IP pins up front" and "Allow compile after edit" checkboxes from `web/src/workflows/StepCard.tsx` (keeping "Step enabled").
- Passed `ipPins` and `compileAfterEdit` from `web/src/work/WorkScreen.tsx` and `web/src/workflows/WorkflowsScreen.tsx` through `src/server/http.ts`, `src/engine.ts`, and `src/session.ts`, so a global switch off always wins over `fpga` defaults and any `agent.json` / workflow step JSON overrides, while hand-edited `agent.json` and step JSON still work when the global switch is on.
- Moved the augmented fields (`ipPins`, `compileAfterEdit`, `enabled`, `vivadoLogDigest`) into `src/shared/api.ts` and `src/shared/agents.ts` and removed the `declare module` augmentations and `IpAgentDetail` / `IpAgentUpdate` wrappers from `src/workflow-settings.ts`, `src/tools/compile_settings.ts`, and `src/tools/ip/settings.ts`.
- Updated `docs/GUIDE.md`, `web/src/guide/steps.ts`, `web/src/settings.test.ts`, and added `test/harness-switches.test.ts`.
- Checks: `npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, and `npx.cmd vitest run --testTimeout=60000 --hookTimeout=60000` (with `C:/iverilog/bin` on `PATH`): 157 test files passed, 1097 tests passed.


## Off by default
- Updated `compileAfterEditEnabled(id, fileValue, globalValue)` in `src/tools/compile_settings.ts`: `false` → off, `true` → `fileValue ?? (id === "fpga")`, `undefined` → `fileValue ?? false`.
- Passed the global `compileAfterEdit` value in `src/agent.ts`, `src/session.ts`, and `src/engine.ts`.
- Changed `DEFAULT_SETTINGS.compileAfterEdit` to `false` in `web/src/settings.tsx` with help text noting "Off by default; it did not help in a quick measurement.", and updated `docs/GUIDE.md`.
- Updated tests in `web/src/settings.test.ts`, `test/agent-store.test.ts`, `test/agent.test.ts`, `test/harness-switches.test.ts`, and `test/session.test.ts`.
- Checks: `npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, and `npx.cmd vitest run --testTimeout=90000 --hookTimeout=90000` (with `C:/iverilog/bin` on `PATH`): 168 test files passed, 1155 tests passed.
