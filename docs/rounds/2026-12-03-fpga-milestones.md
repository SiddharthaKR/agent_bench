# 2026-12-03: FPGA milestone round

One unattended round across Milestones 1â€“6 of [`docs/FPGA-ROADMAP.md`](../FPGA-ROADMAP.md). Builders were the agy CLI (Gemini) and Claude Sonnet subagents; the main session briefed, reviewed and verified every commit (tests, typecheck and, for fixtures, fail-before/pass-after). All model measurements use the development model Gemma 4 E4B (`local-fast`, `gemma4-e4b-ctx32768`) on the Windows laptop. **They are development baselines only; acceptance must be rerun on Qwen 3.7-class models on the server.**

## Milestone 1: RTL debugging

### Suite

- Held-out `rtl-debug` suite: **20 seeded SystemVerilog defects** (criterion: at least 20) â€” always-zero, one-cycle shift, fixed-point, stuck FSM, reset at startup and mid-work, X/undriven, valid/ready deadlock, AXI-Lite write and response hold, AXI4-Stream TLAST, skid buffer, reset synchronizer, latency mismatch, FSM default, signed compare, counter wrap, FIFO full flag, saturating add, blocking assignment in `always_ff`.
- Separate **dev split** of 8 different designs (`dev-*`, `"split": "dev"`) used for all harness tuning. Held-out artefacts were not used for tuning.
- Every task's starting design fails its private check and its reference edit passes (`examples/eval/test/project-references.test.ts`).

### Held-out baseline (20 tasks, Gemma 4 E4B, 300 s per task)

| Mode | Pass | Median time | Notes |
|---|---|---|---|
| Raw one-shot | 12, 11, 12 / 20 (3 repeats) | 3 s | noise about Â±1 task |
| OpenCode (same model) | 13/20 | 39 s | 11 first-run results were OpenCode `provider.no-route` before any model call; counted NOT RUN and rerun after `af729ca` |
| Agent Bench debug workflow | 4/20 | 178 s | 3 false-success claims; 6 runs had a correct RTL fix (private judge PASS) but the workflow failed at `build-fixed` |

Agent Bench does **not** meet the Milestone 1 bar yet. Runs: `runs/fpga-baseline/m1-20-{raw,harness,opencode,opencode-retry}`.

### Dev-split diagnosis and fixes

Dev split (8 tasks × 2 repeats; held-out artefacts not used):

| Run | Pass | Median time | Done but judge FAIL |
|---|---|---|---|
| raw | 11/16 | about 8 s | n/a |
| harness-0 (before) | 0/16 | about 158 s | 2 |
| harness-1 (`e956b61`) | 3/16 | about 158 s | 2 |
| harness-2 (`69c0dfc`) | not measured | not measured | not measured |

- `e956b61`: the text protocol accepts colonless `key value` tool arguments (Gemma's `tb_skeleton` calls were all rejected before, so no reproducer was ever written); step budgets fit the task budget; a `workflowClaim` helper marks reproducer-only passes as unverified.
- `69c0dfc` (unit-tested, not yet measured end to end): a one-shot whole-file repair before the tool loop, with the existing compile/reproducer/regression gates; a module name and port-list gate; first-failure lines given to the repair up front; `claim` and `falseSuccess` recorded in `result.json`. The RTL agent still repairs only RTL and tests still come only from the testbench agent.
- Remaining main cause on dev: repair quality inside the tool loop (8 of 13 harness-1 failures), not plumbing.

### Not done

- Held-out re-run after the dev fixes: not run; the local Ollama server stopped answering under combined evaluation load (a 5-token request timed out after 60 s) and needs a restart by the owner. Harness-2 must first be measured on dev.
- Acceptance on Qwen 3.7-class server models.

## Milestone 2: one evidence contract

- `VerificationCheck`/`VerificationSummary` carry tool version, artifacts, worst slack and target clock, LUT/FF/BRAM/URAM/DSP, baseline deltas, latency, changed files, checkpoint, reproduction command, HLS II/latency/diagnostics and a `completion` state (`21a294a`, `e415094`, `248c3e5`).
- A source edit is VERIFIED only when every required check kind passed after the last edit; `requiredChecks` comes from `project.json`, defaulting to compile+simulation for RTL edits.
- Parsers with fixtures for Icarus, Verilator and Vivado/xvlog output, Vivado timing summary and utilization (UltraScale+ and 7-series).
- One card in Work, Workflows, Trace and Evals. Two bugs found while screenshotting the app were fixed: compile filed as simulation when the target path contained `sim/` (`0e821d6`), and later turns losing their card because local servers reuse tool-call ids (`634bb0c`).
- Left: per-run evidence in the Evals results table.

## Milestone 3: Vivado synthesis, implementation and timing loop

- `src/fpga/vivado-loop.ts` (`dff40d4`, `81d615b`): baseline capture, report parsing (WNS/TNS/WHS/THS, worst path, DRC, clocks, `check_timing`), failure classification (logic depth, fanout, routing, clock/reset, constraint, tool/setup), one bounded change, functional regression before acceptance, timing/resource/latency deltas, NOT PASS with logs kept on timeout or interruption.
- Five held-out timing tasks (`ebb9d85`), run for real on the licence-free part `xcku3p-ffva676-1-e`:

| Task | Clock | Start | Reference |
|---|---|---|---|
| logic-depth | 2.0 ns | WNS âˆ’0.216 | WNS +0.367, same latency |
| fanout | 1.1 ns | WNS âˆ’0.113, TNS âˆ’39.0 | WNS +0.234 |
| dsp-bram-inference | 2.2 ns | WNS âˆ’2.095, DSP 0 | WNS +0.294, DSP 1, BRAM 0.5 |
| pipeline-depth | 1.5 ns | WNS âˆ’0.468 | WNS +0.543 |
| clock-constraint | 2.5 ns | no clock on 66 registers | WNS +0.993 |

- **Blocked:** the private target RFSoC device licence is expired, so the loop has not run on the private board flow, a PyRPL-style project, or a multi-clock/block-design project.

## Milestone 4: timing and resource optimization (first slice)

- `timingGoals` in `project.json` (target clocks, latency range, resource ceilings, repeat count) and repeated implementation with different placer directives; a conclusion is flagged noisy when WNS sign or improvement direction differs (`565bc17`).
- `fpga-vivado-loop-check` workflow command.
- Left: a real baseline-versus-candidate noise run, inference-change detection across alternatives, critical-path-to-source mapping.

## Milestone 5: block design, IP and Vitis HLS

- Block-design checker for `write_bd_tcl` scripts, including hierarchical designs (`fd93ef1`): address overlap/missing, clock domain/frequency, reset polarity/connection, interface connection/width. On a real private design it reported 0 findings, and both injected faults (overlapping address, disconnected AXI reset) were caught with no other findings.
- Block-design diff, wrapper/bitstream/XSA freshness and three workflow commands (`80185e1`).
- Vitis HLS flow csim â†’ csynth â†’ cosim â†’ export_ip with II/latency/resource parsing, deltas and explanations for memory-port and loop-carried bottlenecks (`248c3e5`); three held-out HLS tasks run for real, see [`2026-12-03-hls-references.md`](2026-12-03-hls-references.md) (`6c14793`, registered in `09a2d98`). The HLS preset now uses `vitis-run --mode hls` when `vitis_hls` is absent (2025.2).
- PyRPL Python/RTL consistency: four tasks for register offsets, gain binary point, readback sign extension and limit ordering (`ae6ae54`).
- Left: held-out BD integration tasks in the eval runner.

## Milestone 6: product readiness

- Supported-tool matrix with versions verified on the Windows laptop: [`docs/SUPPORTED-TOOLS.md`](../SUPPORTED-TOOLS.md) (`d4de499`).
- Left (owner): Linux `.deb`/AppImage on the target machines, clean-machine first use, a large existing Vivado repository, the repository licence.

## Other

- OpenCode usage metrics (`c4f734c`) and no-route retry (`af729ca`).
- Model calls no longer fail at Node fetch's 300 s header timeout when a busy server queues the request (`c1d6d11`); seen in the desktop app, where a queued turn showed "Could not reach the model server". The turn now waits until its own limit.
- The desktop app was checked by driving the real Electron window over its DevTools port (Trace VERIFIED / NOT VERIFIED cards, Evals wording). The Linux `.deb`/AppImage has not been built or run.
- Full suite on Windows: 1,591 tests pass when run with Git Bash first on PATH (with WSL's `bash.exe` first, the CVDP script test fails).
- Privacy: user-visible text describes the hardware target generically (`a7616bb`, `09a2d98`, `940800b`); internal ids and paths are unchanged for compatibility.
- Desktop-app screenshots of the evidence card are still to be taken (computer-use approval needs the owner at the laptop); the web-build screenshots taken during the round are in `runs/ui-screenshots/` (not committed).
