# FPGA-first roadmap

**Current release checkpoint (2026-12-16):** REL2 Preview.7 is implemented and locally qualified on local master. REL1 and the dated milestones below are historical/product context. Installed-server/model/sandbox acceptance and the retained write-cost limitation remain release blockers; use the [Execution queue](HARNESS-IMPROVEMENT-PLAN.md#execution-queue) and [qualification report](REL2-QUALIFICATION-20261216.md). R3 and new factory features wait for REL2 acceptance.

Product roadmap dated 2026-12-02. For current engineering order and acceptance criteria, follow the [active harness improvement plan](HARNESS-IMPROVEMENT-PLAN.md#execution-queue). The milestones below describe longer-term product scope.

## Product focus

Agent Bench is a local-first FPGA engineering harness. Its [long-term goal](HARNESS-IMPROVEMENT-PLAN.md#autonomous-design-from-specification-to-bitstream) is to generate an entire design from a specification and approved board facts, then deliver a timing-clean bitstream that can be rebuilt and independently checked. Existing-project repair remains a core capability. Report starter completion, clean-start design and physical hardware validation separately.

For now the supported product scope is:

- AMD/Xilinx FPGA projects;
- SystemVerilog as the primary HDL, with Verilog compatibility where it costs little;
- the private target RFSoC board as the primary real-board development and acceptance flow;
- PyRPL-style mixed Python/SystemVerilog DSP projects as the second priority project family;
- Icarus and Verilator for fast checks;
- Vivado simulation, synthesis, implementation, timing and block designs;
- Vitis HLS;
- AXI4-Lite, AXI4-Stream, fixed-point and DSP pipelines.

GPU, AI-accelerator/DPU, SmartNIC/networking, DSP as a separate product, and quantum work are deferred. Existing code remains available, but it is maintenance-only and must not displace the FPGA milestones below. General editor, MCP and cloud features are also secondary unless an FPGA milestone requires them.

## Recorded decisions

### User decisions

- Focus the product on FPGA for now; retain other domain experiments without advancing them.
- Use the existing workflow engine for debugging instead of building a benchmark-only path.
- Keep SystemVerilog as the HDL priority.
- Keep the private target RFSoC development flow as the first real-hardware priority.
- Treat Gemma runs as development and baseline measurements only; rerun acceptance on Qwen 3.7-class open models on the server. Those acceptance runs have not yet been completed.
- Keep PyRPL-style mixed Python/RTL projects as a priority FPGA/DSP development flow.
- Commit completed changes with descriptions that preserve both user and implementation decisions.

### Implementation decisions

- Debug workflows are opt-in workflow starters, matching the existing item-12 brief; they do not appear as ordinary workflows until a user adds one.
- A reproducer uses an explicit `expectFailure` command gate. Only a completed semantic failure is accepted; timeout, cancellation, missing commands and execution errors remain failures.
- Fault localization starts from a compact failure/waveform window and walks recognized SystemVerilog drivers backward with a bounded, explicitly best-effort parser.
- Initial fixtures and parsers use idiomatic SystemVerilog (`logic`, `always_comb`, `always_ff`, assertions/testbench checks) before Verilog-only variants.
- Licensed Vivado acceptance work targets the private target RFSoC board first, including RFSoC clocks/resets, AXI integration, block design, timing and bitstream evidence.
- PyRPL acceptance keeps Python hardware modules, RTL register maps and fixed-point DSP behavior synchronized and bit-true.

## Baseline and evidence

The current unbiased VerilogEval held-out result with Gemma 4 E4B is 64/117 (54.7%) through the harness versus 49/117 (41.9%) raw. Median time is 18.3 seconds through the harness versus 3.7 seconds raw. This establishes that the harness can improve a small local model, but it covers specification-to-RTL only, uses one principal held-out run, and does not prove superiority over OpenCode or a frontier coding agent.

Initial `local12` (`gemma4-12b-ctx16k`) project baselines are recorded in [`docs/rounds/2026-12-02-fpga-baseline.md`](rounds/2026-12-02-fpga-baseline.md): `rtl-debug` is 4/4 `raw` vs 1/4 gated `harness` (two `harness` runs timed out under step caps on slow local calls, including `stuck-fsm` after a valid RTL fix), and `pyrpl` is 1/8 `raw` vs 3/8 `harness` (compile/tool loop helped 3 tasks, while `clip-direction` regressed and edge-case functional checks still missed without directed simulation).

Keep the existing rule: pass or fail comes from a tool or judge, never from the agent saying that it is done. Every future result must also distinguish `PASS`, `FAIL` and `NOT RUN`; missing evidence is not success.

## Current gap summary

| Area | What exists | Gap to close |
|---|---|---|
| RTL generation | Compile/simulate tools, interface checks, targeted skills, error hints, golden comparison, waveform tools | Functional simulation and regression are not consistently required; complex state and protocol behavior remain weak |
| Existing RTL debugging | Failure output, retry workflows, waveform inspection, error library | No complete reproduce-localize-fix-regress workflow; item 12 was on hold |
| Vivado engineering | Batch commands, IP reference, BD address checks, log digest, timing/report parsers | No validated synthesis-to-implementation repair loop on representative licensed projects |
| Timing/resources | Timing-path parsing, HLS II parsing, pipelining and fixed-point guidance | No enforced baseline comparison, latency policy, functional-equivalence gate or resource budget |
| BD/IP integration | IP pins/parameters, Tcl and address-map guidance, private target RFSoC examples | Clock/reset/interface connectivity and regenerated-design verification are incomplete |
| Vitis HLS | Skills, starters and report parsing | No measured C reference -> csim -> csynth -> cosim -> Vivado integration workflow |
| Product readiness | Desktop/browser app, approvals, checkpoints, traces, starters and Linux scripts | Linux packages and real office-server flows are not fully validated; no consolidated FPGA evidence report |
| Evaluation | VerilogEval and small project tasks | No held-out debug, timing, BD or HLS suites; no same-model comparison with OpenCode |

## Milestone 1: reliable RTL debugging and regression

This is the next milestone and reopens plan item 12.

Build one standard debugging workflow:

1. Run the supplied reproduction before editing and save the exact failing command and artifact.
2. Classify the failure as compile, testbench, functional/latency, unknown-value/reset, protocol, synthesis or timing.
3. For functional failures, record the first mismatching cycle and relevant signal values when the available artifacts permit it.
4. State one testable hypothesis and make the smallest coherent change.
5. Rerun the original reproduction.
6. Run the configured regression checks.
7. Report changed files, original result, regression result and anything not run.

First supported cases:

- output is always zero;
- output is shifted by one cycle;
- signed/fixed-point mismatch;
- FSM stuck or illegal transition;
- reset failure at startup or during work;
- `X` propagation or undriven output;
- AXI valid/ready or response deadlock;
- compile succeeds but simulation mismatches.

Acceptance criteria:

- The workflow refuses to edit when the initial failure cannot be reproduced, unless the user explicitly authorizes exploratory work.
- It never reports `fixed` without the original reproduction passing after the edit.
- It records whether regression checks passed, failed or were not run.
- A hidden held-out suite contains at least 20 seeded defects across the cases above.
- Agent Bench beats the same local model's raw one-shot repair rate by a predeclared margin, with no increase in false-success claims. Set the numeric keep threshold after three baseline runs quantify noise.

## Milestone 2: one FPGA evidence contract

Create one result structure and UI summary used by interactive turns, workflows and evaluations:

- compile, lint, simulation, synthesis, implementation and timing status;
- the exact command and tool version for each check;
- first failure and artifact paths;
- worst slack and target clock when timing ran;
- LUT, FF, BRAM, URAM and DSP usage when synthesis or implementation ran;
- baseline-versus-candidate deltas;
- declared and observed latency when available;
- changed files and checkpoint;
- unverified claims and `NOT RUN` checks;
- a reproduction command or saved workflow run.

Acceptance criteria:

- The same schema renders in Work, Workflows, Trace and Evals without inventing unavailable values.
- A source edit cannot receive a verified-complete state until the project's required checks pass.
- Parser fixtures cover supported Icarus, Verilator and Vivado output variants.

## Milestone 3: Vivado synthesis, implementation and timing loop

Turn the current Vivado helpers into a closed loop:

1. Capture the baseline synthesis/implementation evidence.
2. Parse DRC, timing summary, critical paths and utilization.
3. Classify failures as logic depth, fanout, routing, clock/reset, constraint, CDC or tool/setup problems where evidence permits.
4. Apply one bounded RTL, XDC or Tcl change.
5. Rerun functional regression before accepting an implementation improvement.
6. Compare timing, latency and resources with the baseline.

Acceptance criteria:

- Validated first on the private target RFSoC flow, then on a PyRPL-style project and at least one additional representative licensed AMD/Xilinx project; the set must include a multi-clock or block-design project.
- An improvement is rejected if functional regression fails or latency changes without permission.
- The final report includes timing and resource deltas, not only the latest absolute values.
- Interrupted or timed-out Vivado jobs retain logs and end in an explicit non-passing state.

## Milestone 4: timing and resource optimization

Add controlled optimization only after Milestone 3 is dependable.

- Define per-project goals and budgets in `project.json`: target clocks, allowed latency, and resource ceilings.
- Map critical paths to likely RTL operations and source locations when possible.
- Detect unintended changes in DSP/BRAM inference.
- Compare alternatives by correctness, slack, latency and resources; do not optimize a single metric invisibly.
- Repeat implementation when place-and-route noise could reverse a conclusion.

Acceptance criteria:

- A held-out timing suite includes logic-depth, fanout, inference, pipeline and constraint cases.
- Every accepted optimization passes the same functional regression as the baseline.
- Results expose the full trade-off and identify measurements that are noisy or unavailable.

## Milestone 5: block design, IP and Vitis HLS

Complete the two integration paths after the core RTL and Vivado loop:

### Block design and IP

- Verify clocks, resets, interface widths, protocol conversions and address assignments.
- Prioritize the private target RFSoC data converters, clocking, AXI control and stream connectivity.
- For PyRPL-style projects, verify that Python register definitions, RTL offsets and fixed-point formats stay synchronized.
- Compare regenerated Tcl/BD state with the accepted baseline.
- Confirm wrapper and XSA freshness.
- Add held-out integration cases for broken address, clock, reset and interface connections.

### Vitis HLS

- Implement C reference -> csim -> csynth -> cosim -> exported IP verification.
- Compare numerical accuracy, II, latency and resources.
- Explain loop-carried dependencies and memory bottlenecks using report evidence.
- Add held-out correctness and performance tasks.

Status 2026-12-03: `src/fpga/hls-flow.ts` runs csim, csynth, cosim and export_ip as evidence checks (II, latency, resources, deltas, bottleneck explanations); three held-out tasks live in `examples/eval/tasks/hls/` with `examples/eval/test/hls-references.test.ts` (real Vitis 2025.2 run recorded in `docs/rounds/2026-12-03-hls-references.md`). Numerical-accuracy comparison beyond exact csim match is not done.

## Milestone 6: FPGA product readiness

- Validate the Electron `.deb` and AppImage on the target Linux machines.
- Record supported versions of Node, Icarus, Verilator, Vivado and Vitis.
- Provide an FPGA project-health summary and an exportable evidence bundle.
- Test first use on a clean machine and on a large existing Vivado repository.
- Choose and document the repository licence before wider distribution.

## Evaluation policy

Maintain separate tuning and held-out sets. Never tune prompts, skills or tools from held-out failures. Use frozen commits and record model ID, serving settings, tool versions and hardware.

For each milestone, compare:

1. raw local model;
2. the same local model in OpenCode;
3. the same local model in Agent Bench;
4. a frontier cloud agent as a product-level reference when policy permits.

Track success, first-try success, repaired success, false-success rate, regressions introduced, wall time, model/tool calls, tokens and required human interventions. Run enough repeats to establish noise before choosing a keep threshold.

## Ordered work queue

1. **Done, 2026-12-02:** write the Milestone 1 debugging workflow contract and fixtures; use `docs/research/2026-11-29-rtl-debugging.md` and the existing item-12 brief as inputs. Implemented by `c2732a7`, `98655d8` and `59ff68f`.
2. **Done, 2026-12-02:** add the first four held-out defect families: always-zero, one-cycle shift, signed/fixed-point and stuck FSM. Implemented by `1bda049`.
3. **Done for the first debug starter, 2026-12-02:** implement reproduce-before-edit and original-test-plus-regression gating. The fail-first semantic gate and ordered post-repair checks are in `c2732a7` and `59ff68f`; initial `local12` `rtl-debug` and `pyrpl` baselines are recorded in `docs/rounds/2026-12-02-fpga-baseline.md` (`e45dbd7`).
4. **Mostly done, 2026-12-03:** unified evidence schema, parsers (`src/fpga/tool-output.ts`), verified-complete gate and the shared `VerificationCard` in Work, Workflows, Trace and Evals. Remaining: feed real Vivado/Icarus runs through `checkFromOutput` and pass the project required-check list to `buildToolVerification`.
5. **Done for the development model, 2026-12-03:** raw ~12/20, OpenCode 13/20, Agent Bench 4/20 on the 20 held-out defects with Gemma 4 E4B; see [`docs/rounds/2026-12-03-fpga-milestones.md`](rounds/2026-12-03-fpga-milestones.md). Milestone 1 is **not** met. Next: measure `69c0dfc` on the dev split, re-run held-out once, then rerun all three on Qwen 3.7-class server models.
6. **Started, 2026-12-03:** Vivado loop, five held-out timing tasks (licence-free part), timing goals and noise flagging, block-design checker, Vitis HLS flow and tasks. The private board flow is blocked on an expired device licence.

Do not begin a later milestone merely because an earlier one has code. Advance when its acceptance evidence is recorded in `docs/rounds/`.
