# Agent Bench full code check · 2026-11-28

**Revision reviewed:** `big-models` at `aa464b2`. Both TypeScript checks passed. The requested web build failed in this environment. Vitest reported **896 passed, 5 failed, 0 skipped**. The laptop configuration explains one of those five. Separately, a real Icarus compile error received a passing quality verdict, and starting an evaluation from the web API returned HTTP 500.

## Requested checks

| Command | Exit | Observed result |
| --- | ---: | --- |
| `npx.cmd tsc --noEmit` | 0 | Root, tests and examples type-checked. |
| `npx.cmd tsc --noEmit -p web/tsconfig.json` | 0 | Web project type-checked. |
| `npm.cmd run web:build` | 1 | TypeScript passed. While bundling `web/vite.config.ts`, esbuild reported access denied reading an ancestor of the temporary checkout. A separate production build using `vite build --configLoader native` passed, transforming 117 modules and emitting the HTML, JS and CSS. |
| `timeout 900 npx.cmd vitest run --testTimeout=60000 --hookTimeout=60000` | 1 | 111 test files, 106 passed and 5 failed. All 901 tests ran in 25.18 s, including the RTLLM reference simulations. |

I worked from disposable Windows copies with Node 24.21.0, npm 11.19.0, the installed dependencies, the laptop's local configuration and `C:/iverilog/bin` first on PATH. Two commits landed during the review. I repeated the checks at `aa464b2` so the results include the guide and the eval plug-in startup fix. I ran the final suite in a copy named `Harness` because one reference test depends on that directory name.

| Failing test | What happened |
| --- | --- |
| `test/quality.test.ts:107` | The test expects the executable names `verilator` and `yosys` even when the laptop overrides their commands. **Confirmed by control:** the same assertion passed with only the shared configuration. The test should use an isolated config fixture. |
| `test/eval-isolation.test.ts:78` | The nested web build without the eval example stopped at the same esbuild directory-access error as the standalone build. |
| `test/starters.test.ts:328` | The nested web build without the RFSoC board and PyRPL samples stopped at the same esbuild error. |
| `test/project-tools.test.ts:90` | A project command with a one-second deadline and a child process exceeded the test's own 15-second limit. Cleanup also reported `EBUSY` on its temporary directory. |
| `test/server-panels.test.ts:167` | Stopping a ten-second command took another 8,607 ms to produce its exit event. The assertion requires less than 5,000 ms. |

The two nested builds establish an environment limitation. The process-stop results establish what the application does when Windows process termination fails here. Neither result depends on model configuration.

## Findings

**Verified** means I ran the relevant code or command. **Static** means I traced the implementation. Where a check used a fake process, injected error, or path lookup, the finding says so.

### Data integrity and project boundaries

1. **Bug · static — switching folders can save an edit into the wrong project.** `web/src/work/useFile.ts:30`, `web/src/work/useFile.ts:176`, `web/src/App.tsx:97`. Edit A's `top.v`, then immediately use the desktop File → Open Folder menu to switch to B. The new render sets the folder ref to B before the old effect flushes A's dirty tab. Its write can overwrite B's `top.v` while leaving A unsaved. Bind each tab and queued write to its originating project, and await that project's flush on the menu path.

2. **Risk · static — linked project paths can cross the project boundary.** `src/tools/paths.ts:13`, `src/server/files.ts:159`, `src/tools/write_file.ts:39`. A project may legitimately contain a junction to a shared HDL directory. Saving a file under that link passes the lexical containment check and writes to the shared directory. Canonicalize the project root and the existing target or nearest existing parent. Apply the same containment policy to the editor and agent tools, including link changes during a write.

3. **Risk · static — project search and the editor expose the app's local credentials when the repository is the project.** `desktop/main.mjs:112`, `src/server/files.ts:8`, `src/server/files.ts:143`. The development desktop defaults to the repository folder. With a key configured in its `config.local.json`, browsing the file or searching for a matching setting can return the value to the web UI. The config API itself explicitly selects public fields at `src/engine.ts:98`. Keep the app-owned credentials file outside the browsable project, or exclude its canonical path from tree, search and content reads. I inspected the data flow without retrieving any real credential.

4. **Bug · verified — concurrent MCP settings saves lose updates.** `src/config.ts:46`, `src/config.ts:57`. Two simultaneous saves for distinct agents against one synthetic settings file both completed. Only the second entry survived. Serialize the complete read–modify–write operation per config file and atomically replace the file. Coordinate writers across processes if they share it.

5. **Bug · verified — a delayed run-store write can terminate the server process.** `src/run-store.ts:57`, `src/run-store.ts:68`. A successful initial save followed by a simulated disk-full error on the scheduled save terminated an isolated Node process with exit 1. Catch persistence failures at the timer boundary, keep the run marked unsaved, and surface the error so it can be retried. At `src/run-store.ts:100` a separate injected rename failure also left one unpublished `.tmp` file. Remove that file on terminal failure.

6. **Bug · verified — one malformed history record disables the workflow history list.** `src/run-store.ts:209`. A syntactically valid saved record with a matching ID, workflow, state and `task: null` made `listSavedWorkflowRuns` throw on `.split()`. Validate required field types per record and skip or flag the damaged entry so other runs remain visible.

7. **Bug · verified — packaged workflow edits target the installation.** `src/engine.ts:49`, `src/engine.ts:206`. With distinct synthetic resource and user-data directories, saving a workflow created it under resources. A read-only install will reject the edit, and an upgrade can replace edits in a writable install. Store user workflows in the data directory and resolve them by ID over shipped defaults. Apply the same ownership rules to deletion.

### Incorrect results and failed operations

8. **Bug · verified — RTL that fails compilation can earn `QUALITY PASS`.** `src/tools/quality.ts:51`, `src/tools/quality.ts:67`. With Icarus as the configured checker, `module top( ; endmodule` produced a syntax error and compiler exit 2. The quality report listed Icarus and passed with zero findings. The Icarus and Verilator branches parse warnings but do not reliably turn compiler errors or timeouts into failing findings. Check the process result, retain the diagnostic and handle the configured policy for warning-only exits.

9. **Bug · verified — the web UI cannot start an eval run.** `examples/eval/plugin.ts:65`. Starting the local server and submitting a run with workflow `verilog-raw` and server `local` returned HTTP 500 with `EISDIR` before problem execution. The handler gives `loadConfig` a directory where it expects the local config filename. Pass `path.join(options.dataDir, "config.local.json")` as the core engine does.

10. **Bug · verified — the eleventh diagnostic can reverse the project tool's verdict.** `src/project-tools.ts:31`. A command exited zero after printing ten GCC-format warnings and then an error. The agent tool returned `ok: true` because it removed the eleventh problem before checking severity. Decide success from all parsed problems and limit only the displayed list.

11. **Bug · verified — a successful workflow command can trigger a failure or retry.** `src/workflow.ts:134`. A command step supplied with exit 0 and the single output line `Error count: 0` ended in `failed`. Match tool-specific failure diagnostics or explicit verdicts, allowing successful summary lines. Preserve detection of simulators that print a real failure and exit zero.

12. **Bug · verified — the golden CSV checker accepts missing measurements.** `src/calc/golden.ts:120`, `src/calc/golden.ts:92`. A blank simulation cell matched a golden zero because numeric conversion maps an empty string to zero. In keyed mode, simulation rows containing only `1,5` also passed against golden rows `1,5` and `2,6`. Require a nonempty numeric cell and verify one-to-one key coverage for a complete comparison.

13. **Bug · verified — compile and simulation tools split a single RTL filename at spaces.** `src/tools/compile.ts:47`. With a real file named `counter top.v`, the shared compile helper returned `File not found: counter`. Accept a filename array while retaining compatibility with existing string callers, and define quoting for legacy strings.

14. **Bug · verified — Windows stop and timeout can leave commands running.** `src/tools/exec.ts:29`, `src/tools/exec.ts:84`, `src/server/http.ts:192`. The two process-stop tests above exercise the terminal and agent entry points. Windows reported access denied to `taskkill` in this environment. The code discards its output and never observes the asynchronous exit status, so a failed termination gives neither a fallback nor a useful error. Observe the result, report incomplete termination, and give the caller a bounded completion path. A Windows Job Object can give the launcher ownership of the process tree.

15. **Bug · verified with a fake PTY — concurrent creates exceed the 12-terminal limit.** `src/pty.ts:120`, `src/pty.ts:124`. Thirteen concurrent creates against an empty manager all succeeded with an inert factory. Each counted live shells before awaiting the factory. Resolve the factory before counting and inserting synchronously, or reserve a slot before the await and release it on failure.

16. **Bug · verified with a stub launcher — desktop launch fails from a Windows path containing a space.** `desktop/launch.mjs:16`. Running the real launcher under an `Agent Bench` directory with a prebuilt index and a harmless Electron stub exited 1. The shell treated the path through `Agent` as the command. Resolve Electron's executable and spawn it directly with an argument array. Also return a failure when spawning produces an error or a null status.

### Evaluation scripts, documentation and test coverage

17. **Bug · verified target — VerilogEval setup and comparison use the old script location.** `examples/eval/scripts/server_setup.sh:42`, `examples/eval/scripts/server_run.sh:61`. Running the exact setup subcommand from the repository root produced `MODULE_NOT_FOUND`. The default `both` run uses that same missing module after scoring, and can announce a saved comparison even if generation fails. Resolve the report module relative to the calling script and check its exit status before announcing success. The full model-scoring jobs were not run.

18. **Bug · static — the CVDP harness image refers to two old build-context paths.** `examples/eval/scripts/bench/cvdp_agent/build.sh:5`, `examples/eval/scripts/bench/cvdp_agent/Dockerfile:16`. Launching the build script from a clean checkout points Docker at a missing Dockerfile. Correcting that argument alone leaves a missing `COPY` source for `run.mjs`. Both sources now live under `examples/eval/scripts/bench/cvdp_agent/`. Use those source paths and include the core CLI's runtime dependencies in the image. Docker was not run.

19. **Bug · static — a clean checkout can silently skip a local eval's quality score.** `examples/eval/scripts/eval_local.sh:98`. With a generated `gain` design, the quality command reads the spec from the old top-level `evals/gain` path. A clean checkout ships it at `examples/eval/evals/gain/spec.md`. Failure leaves the result as `skipped`. Resolve the spec under `$eval_root` and distinguish a failed quality invocation from a deliberately skipped check.

20. **Bug · verified — the RTLLM reference test depends on the checkout basename.** `examples/eval/test/bench-rtllm.test.ts:120`. With both Icarus and the reference dataset present, the test skipped in a differently named checkout. All 13 tests in that file ran and passed when the checkout was named `Harness`. Resolve `external/rtllm` from the current repository root or an explicit dataset setting.

21. **Nit · verified path lookup — user-facing scoring instructions still name missing scripts.** `README.md:55`, `docs/server.md:56`, `docs/verilog-eval.md:58`, `examples/eval/evals-external/README.md:12`. For example, the README's `bash scripts/eval_set.sh tuning` points to an absent file. Update the commands to `examples/eval/scripts/` and the README's external-eval guide link to `examples/eval/evals-external/README.md`.

22. **Nit · verified by compiler — unused imports remain.** `src/session.ts:31` imports the unused type `ToolContext`. Running the root type check with `--noUnusedLocals --noUnusedParameters` also flagged unused imports at `test/interface.test.ts:2`, `test/quality.test.ts:2`, `test/saved-runs.test.ts:1`, `examples/eval/test/eval-plugin.test.ts:1` and `examples/eval/test/eval-report.test.ts:18`. Remove the unused imports. The regular type checks pass.

The source scan covered all six requested directories. All 15 shell scripts passed Bash syntax checking, and the checked static relative imports resolved. The workflow validator accepted all eight shipped workflows and the six example workflows. It rejected the pre-existing untracked draft at `workflows/workflow-1.json:6` because its step list is empty. Add a step before running that draft.

**Verdict — Agent Bench is not all clear at `aa464b2`: five tests failed, and independent checks reproduced incorrect pass verdicts and a broken eval-start operation.**
