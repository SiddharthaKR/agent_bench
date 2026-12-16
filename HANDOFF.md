# Handoff: where the work stands and what comes next

## Current — REL2 Preview.7 and primary checkout alignment

Production/test/package source `1a9f0e51033122b48bd825f49cabd419d71c8491`, version `0.2.0-preview.7`. Trace task, verification, checkpoint, execution metrics and final model now share the existing execution boundary; adapter timing evidence replaces mixed-request rates, and absent/estimated usage produces no measured speed. Persisted/reloaded trace controls pass. One clean integrated Linux run: **2,867 passed / 47 skipped / zero failures** (263.14 s), root/web typechecks and both Linux package build/hash/hygiene/version/config/fresh-profile HTTP-200 checks pass. READY FOR SERVER VALIDATION YES; READY FOR RELEASE NO. See the authoritative [Execution queue](docs/HARNESS-IMPROVEMENT-PLAN.md#execution-queue) and [qualification report](docs/REL2-QUALIFICATION-20261216.md) for package/integration completion, exact hashes and next action.

Local master now contains REL2 after the authorized fast-forward; 65/65 primary smoke tests and both typechecks pass. Production/config/version match the qualified source and branch divergence is zero after the final documentation sync. Existing unrelated work remains unstaged; README/roadmap/Claude handoff status insertions preserve their original content. The only working-tree diff-check warning is preserved pre-existing Markdown whitespace in the factory plan. Recovery reference: `backup/master-before-rel2-preview7-20261216`; verified original-file backup/evidence: primary checkout `runs/rel2-preview7-20261216/`. Keep `rel2` and its worktree. Actual installed Vivado/Qwen/GPT-OSS/sandbox acceptance and the retained +37.18% write limitation remain open. Finish REL2 before R3/factory expansion. Do not rerun historical benchmarks or resume old measurement commands from the dated handoffs below. No push, external deployment or publication is authorized.

## Historical handoffs (superseded by the current queue)

The following dated records retain earlier measurements and instructions for audit; their old next actions and active-run notes are not current work assignments.

## 2026-12-16 — REL2 Preview.6 reliability candidate

Continue on `rel2`; production/test/package source `0470f1b019ab47150052849a9608caaa41f780ef`, version `0.2.0-preview.6`. Reproduced inspection false success after `AB_DONE`, missing inspection unknowns, cross-request walkthrough evidence and asynchronous job-note reassignment are corrected with deterministic controls. Clean integrated Linux **2,855 passed / 47 skipped / zero failures**, root/web typechecks pass. Both versioned AppImage/deb builds, independent SHA-256 checks, hygiene/version/config and fresh-profile HTTP-200 launches pass. **READY FOR SERVER VALIDATION: YES; READY FOR RELEASE: NO.** See [the REL2 report](docs/REL2-QUALIFICATION-20261216.md) for exact installer hashes, scope and remaining limits. Private evidence/installers: primary checkout `runs/rel2-preview6-20261216/` (`packages/`). Preserve older packages and the dirty primary `master` checkout.

Finish REL2 server acceptance before R3 or factory expansion. No new inference, synthesis/implementation, local Qwen/GPT-OSS installation, model-policy change or speed claim was needed. The retained write regression remains +37.18%; historical V1 failure and separately corrected V2 adjudication remain visible. Next after local qualification: [actual installed Vivado and Qwen/GPT-OSS checks](docs/REL2-SERVER-VALIDATION.md), including same-host performance acceptance and installed sandbox behavior. No publication/deployment/merge/push is authorized.

## 2026-12-15 — Integrated Work chat benchmark done; R9, A3.1, A6.1 offline progress

- C3 integration `684c139` (R7 + R8 + retry) scored 7/12 independent code passes against C1's 4/12. It gained write-r1..r3 with no losses and no false Verified, so it is kept. Report: `runs/c3-integration-20261215/measure/summary.md`.
- Repair is still unmeasured: the first model response is silent for 240 s and the watchdog aborts it. Diagnose that next.
- R9.1–R9.3 input coverage is implemented and reviewed, uncommitted: 367/367 focused tests pass and typecheck is clean.
- A3.1 grader controls were rerun under cocotb 1.9.2 and are ready for smoke trials.
- The A6.1 offline driver and its mock dry run pass. The live run waits for an A4.1 live plan pass.
- The GPU is free now. Planned GPU order: the A4.1 live plan run, then the A3.1 smoke trials, then diagnosing the silent repair response.

## 2026-12-15 — Work chat baseline and matched candidates

- C1, C2 and C3 each completed all 15 trials. Independent code passes were 4/12, 5/12 and 7/12. Read-only passed 0/3 in each arm. The [execution queue and evidence log](docs/HARNESS-IMPROVEMENT-PLAN.md#evidence-log) link the local reports.
- C2 missed the retention rule. The full FPGA agent stays default. C3 recovered all three write trials with one counted retry each. The measured candidate is isolated at `dcf7d28` on `codex/c3-parser-retry`.
- The model lock and the temporary system wake request have been released. Review R7 and R8 before any integration, then run a fresh matched comparison. Keep reply caps and project-grounded Q&A as separate experiments.

## 2026-12-11 — A4 live attempts 005–006

- Both failed at plan validation (gemma4 e4b, no Vivado). Prompt fix `ca28621` removed the pin mismatches; the model still gets domains, I/O standards, module split and traceability wrong. Next: decompose planning or try a stronger model. Details in `docs/HARNESS-IMPROVEMENT-PLAN.md`.

## 2026-12-11 — R6.3 fresh acceptance done

- 12 held-out `rtl-accept` cases (commit `63923a9`), 108 trials at HEAD `63923a9`, no stalls. Default workflow 20/36, raw 8/36, cheap-first 17/36; verified-but-judge-failed 0, 2 false claims (default, `acc-arith-smul`). Default over raw supported (3 gained, 0 lost, p 0.25); over cheap-first inconclusive (p 0.50). Dev-to-acceptance drop flagged (default 78% to 56%). RFSoC, PyRPL, board and hardware acceptance unavailable. V2 is READY. Details: evidence log in `docs/HARNESS-IMPROVEMENT-PLAN.md`, data in `runs/r63-20261211`.

## 2026-12-11 — E5 board retest and regression triage

- 8 board trials (KCU116 dev and SCU35, baseline `ecaa1f1` vs candidate `7fb6240`, 2 repeats) all failed at the first simulation step; none reached board stages, Vivado or the judge. Empty `judge=` means the judge was never invoked (it runs only after a promoted `done` workflow), not a driver bug.
- Broad Windows run on master: 2,431 of 2,442 passed. Stale `scripts/verilog_eval.sh` doc paths fixed; `test/eval-isolation.test.ts` times out on Windows (environment). No code regressions. Details in the evidence log of `docs/HARNESS-IMPROVEMENT-PLAN.md`.

## 2026-12-10 (evening) — E1 measured, E3 and the autonomous scaffolding landed

- **E2 staged:** `codex/e4-report` at `7fb6240` includes the guard and the per-arm project runner. All 162 focused checks and typecheck passed. The 30-trial E2.3 comparison is predeclared and its dry run passed. Master integration and live inference follow E4.

- **E1 is done and inconclusive; rewrite stays default.** In 180 paired trials minimal-edit-first used `replace_lines` for 99.5% of edits and cut unrelated changed lines from 670 to 220, but solved 71/90 against 74/90 with 36% more requests. Its one majority loss came from `replace_lines` applied with stale line numbers (E2.2 fix in progress). d2-fsm-lock and d2-reset-load fail in both arms because the model misreads the requirement and the frozen public reproducer passes the result. See the evidence log in [the plan](docs/HARNESS-IMPROVEMENT-PLAN.md#evidence-log).
- **Landed with deterministic evidence:** E3 hint accounting and invalid-call classification (`b6c0bf3`), a parser fix for bodies without `---` (`5863b32`, unmeasured), the E4.1 retry-evidence fix that shows mismatch rows instead of a mislabelled compile error (`4200b4f`), E2.1 stronger public development checks (`91afc8c`) and the E4 common-failure recovery set (`86acbf5`).
- **E4 recovery comparison reviewed.** The evidence fix recovered 20/48 versus 22/48 for old evidence and missed the keep rule. The report is in `runs/e4-recovery-20261210/report.md`. The escalation experiment remains open. Master includes the verified E2 changes at `7fb6240`.
- **E2.3 reviewed.** The first run received zero model responses. After an Ollama reload, both smoke arms passed and the full retry returned 30 valid trials. The stronger checks reduced false public passes from six to zero with 7/15 independent solves per arm, one majority loss and higher cost. The keep rule leaves the checks in development. See `runs/e23-retry-20261210/report.md`.
- **E2 guarded minimal reviewed.** Rewrite solved 75/90 and guarded minimal 72/90. The `d2-reset-pipe` majority loss persisted despite guard intervention, so rewrite stays the default. Report `runs/e2-guarded-minimal-20261210/report.md`. The E3 parser comparison is underway in `runs/e3-parser-20261210`.
- **E3 measured.** The parser fix cut malformed calls from 2/26 to 0/31, with 9/12 independent solves versus 8/12. Both delivered hint lines matched the sent requests. See `runs/e3-parser-20261210/report.md`.
- **A4 exercised.** Four model attempts stopped at planning. The isolated branch `codex/a4-plan-author` at `2923463` handles file and reply output plus a bounded repair. The fourth attempt passed schema validation and failed approved-clock, pin, I/O, and synthesis checks. No bitstream was produced.
- **E5 board comparison running** in `runs/e5-board-20261211`. Broad Windows regression had 44 failures requiring triage. Fresh acceptance remains open.
- **Autonomous track A0–A6** is implemented for deterministic exits (`31b063b` … `e32aa6a`). A scripted control on the KCU116 LED pattern passed every gate with real Vivado (WNS 1.895 ns, WHS 0.066 ns) and a verified clean rebuild. It is labelled scripted control, not an autonomous solve. The model-driven path (plan, checker and RTL authoring) is wired but has not run live; that is A4.

## 2026-12-10 — Autonomous design from specification to bitstream

For a specification-to-bitstream assignment, start with [A0–A7](docs/HARNESS-IMPROVEMENT-PLAN.md#autonomous-design-from-specification-to-bitstream). The first milestone is an isolated clean-start benchmark that distinguishes prepared starters from complete autonomous designs. The earlier unattended KCU116 result used a starter. A clean-start success, independent rebuild and fresh acceptance are still open. Stop at the bitstream unless hardware work is separately authorized.

R1–R5 and the R6.2 pilot are complete. For ongoing [repair work](docs/HARNESS-IMPROVEMENT-PLAN.md#repair-experiments-after-r62), the E1 policy and runner are committed. Check current results and concurrent E3 work before editing. Use the [execution queue](docs/HARNESS-IMPROVEMENT-PLAN.md#execution-queue) for status across both tracks.

## 2026-12-09 — Active development direction

Start with [AGENTS.md](AGENTS.md) and the [execution queue](docs/HARNESS-IMPROVEMENT-PLAN.md#execution-queue). Keep task state and evidence in that queue. Earlier entries below record previous decisions and experiments. The new order is shared agent reliability, reproducible measurement, safe factory repairs, FPGA diagnosis, then independent project trials. Model training and further orchestration depend on measured need.

## 2026-12-05 — Harness adapters plan (model tuning)

[docs/HARNESS-ADAPTERS-PLAN.md](docs/HARNESS-ADAPTERS-PLAN.md) covers what to take from Hugging Face's harness-adapter experiment and how to tune on the A40 (.126; it is an A40 48 GB, not an A100 as older docs say). First steps: paired results, cost per solved problem and the "sometimes-passes" dev subset (S1–S6), then try the published Qwen3.8-27B adapters in our harness (C1). The plan includes no training until those steps are measured.

## 2026-12-05 — Agent Bench application and FPGA factory design review

Reviewed `master` at `ed40688`, including sections 32–38 of the [factory plan](docs/HYBRID-FPGA-FACTORY-PLAN.md#32-building-the-full-plan-2026-12-05). Keep the existing Workflows screen and runner. The highest-value work is making a run's verdict, model selection, human decisions and candidate files agree across the app, CLI and Evals. The full-build branch and single office measurement session in §34.4 can accommodate these changes.

### Application findings

1. **P1 — A malformed graph can finish successfully.** In a scripted runner check, a two-step dependency cycle returned `done` with both steps still `waiting` and zero commands executed. A command depending on an unknown step ran and passed. The editor already detects both errors in **Check setup**, but the runner has separate validation. Move the pure dependency checks into a shared validator used on Run, draft, and CLI entry. If enabled work remains and no step can advance, report the blocked step IDs. Use the same dependencies to lay out the graph so a partial join is visible. [Editor preflight](web/src/workflows/graph-connections.ts#L265) · [Runner scheduling](src/workflow.ts#L587) · [Canvas grouping](web/src/workflows/WorkflowCanvas.tsx#L17)

2. **P1 — A passing command can certify the wrong set of checks.** A scripted workflow declared `goalChecks: ["timing"]` and ran only a fake compile. Its result contained `verifiedCandidate` listing just compile. The field is declared in the schema, while workflow evidence aggregates command statuses. The last-edit freshness logic applies to interactive tool evidence. Resolve required check IDs at start, reject unknown IDs, and bind each passing result to the candidate revision and relevant inputs. Show execution status and verified requirements together in the existing result card. A source change after simulation should make that simulation stale. [Workflow schema](src/shared/api.ts#L204) · [Candidate verdict](src/workflow.ts#L391) · [Evidence paths](src/fpga/evidence.ts#L52)

3. **P1 — Asking a human can strand parallel work.** In a scripted run, one worker asked a question while its sibling finished. The app runner accepted the answer, but the sibling stayed marked `running` and the join stayed `waiting` after both worker promises resolved. A single pending resolver and a run-wide waiting flag govern all lanes. The saver also skips questions, and the answer route needs a live run. Give each pending decision a step/attempt ID, persist it with the run state, and let unaffected lanes record completion. On restart, consume the saved answer once when restarting the affected step. Test answering both before and after restart. [Question handling](src/workflow.ts#L444) · [DAG result handling](src/workflow.ts#L644) · [Run saver](src/run-store.ts#L198) · [Resume and answer routes](src/server/http.ts#L1275)

4. **P1 — The planned two-server benchmark can measure the wrong model.** Desktop workflow steps resolve their own server and model. The project-task evaluator passes the run-wide server and model into each ordinary agent step. The CLI also defaults escalation on, while the app uses the requested switch. A saved workflow configuration alone cannot show which model actually repaired the design. Share one function for resolving agent-step settings across all three callers, retain the eval-specific judge hooks, and record the effective server, model and trace for every attempt. Verify routing with two fake endpoints before the office session. [App dispatch](src/engine.ts#L453) · [CLI dispatch](src/index.ts#L78) · [Project-task dispatch](examples/eval/scripts/project_tasks.ts#L83)

### Factory design findings

- **Protect the final judge from the repair loop.** The project-task harness supplies a callable check backed by the same check directory it later copies for final scoring. A workflow using `problem-check` can therefore receive feedback from the final oracle during repair. Give workers a public reproducer and run the private judge once after the candidate is frozen. In the single server session, compare variants on dev, freeze the selected configuration, then confirm on held-out tasks. Report paired repairs, regressions, false completions and elapsed time. This reconciles §34.4 with the split policy in §33.6. [Task evaluation](examples/eval/src/project-tasks.ts#L80) · [Problem-check dispatch](src/workflow.ts#L223)
- **Define promotion against the original base.** Section 35.2 calls for committing a candidate at stage end. The Git path in Try on both gathers uncommitted changes with `git status`, so a clean, committed candidate can appear empty. The current Keep path also copies files individually without checking whether the user edited the destination since the run began. Record the base revision or file hashes at fork, compare base to candidate, check destination hashes before applying the change, and retain the candidate until regression passes. Acceptance cases are a committed candidate, a conflicting user edit, and an interruption partway through a multi-file promotion. [Candidate comparison and Keep](src/try-both.ts#L235) · [Git change discovery](src/git.ts#L109)
- **Reuse a workflow step as the worker.** Each agent step already starts with fresh context. Express a retry, an independent testbench, and an alternate-model diagnosis as separate attempts through that same entry point. One small supervisor function can choose the next action from evidence, remaining time and intervention policy. The same decision can supply the UI's reason for a takeover or a human question. Make server capacity a property of the physical endpoint or configured resource ID. Two named Mac profiles in the shipped config point to the same endpoint, and the existing parallel-group check compares profile names. [Fresh agent execution](src/engine.ts#L452) · [Parallel-group validation](src/workflow.ts#L98) · [Server profiles](config.json#L18)
- **Give the builder one current specification.** The schema example in §18 still proposes `owns` and `completionGates`, while §32.3 substitutes artifact ports and `goalChecks`. Consolidate the adopted fields, defaults and acceptance tests into one normative section. Keep artifact declarations separate from permission to write: the runner currently uses inputs for staging, and checking an output path in the editor cannot constrain a worker's writes. For unattended execution, enforce the allowed commands and workspace at the execution boundary shared by workflow commands and workers. [Artifact staging and project commands](src/workflow.ts#L196) · [Shell execution](src/tools/exec.ts#L7)

**Recommended build order.** Share graph validation and required-check evaluation first. Fix parallel questions and model routing next. Then exercise one existing-project repair from failure through an isolated alternate-model attempt, promotion and regression. Use that same path for deadline-triggered takeovers and the later child-job features.

**Review evidence.** Four local scripted scenarios exercised the current runner with synthetic workers and commands. All 12 existing tests across workflow graph loops, phase 3, attempt storage, FPGA evidence and the UI question reducer passed. The office models, Vivado, board hardware and desktop UI were outside this source-level review.

## 2026-12-03 round: read this first

- **What landed:** work across all six FPGA milestones, see [`docs/rounds/2026-12-03-fpga-milestones.md`](docs/rounds/2026-12-03-fpga-milestones.md). In short: 20 held-out + 8 dev RTL debug defects, 4 PyRPL consistency tasks, the shared evidence card with a verified-complete gate, the Vivado timing loop with 5 held-out timing tasks, timing goals and noise flagging, a block-design checker/diff/freshness, a Vitis HLS flow with 3 held-out tasks, the supported-tool matrix, and neutral wording for the private board in user-visible text.
- **Milestone 1 is not met:** on Gemma 4 E4B the debug workflow scores 4/20 held-out against raw ~12/20 and OpenCode 13/20. `69c0dfc` (one-shot repair first, port gate, claim recording) is unit-tested but unmeasured; measure it on the `dev-*` tasks before any held-out re-run. Gemma numbers are development baselines only; acceptance is on Qwen 3.7-class server models.
- **Owner actions:** restart the local Ollama service (it stopped answering under evaluation load on 2026-12-03); renew the private RFSoC device licence; build and run the Linux desktop app on the target machines (the Linux app, not the web build, is the reference product); decide whether gpt-oss Harmony-style tool calls should be recognised (see the round report discussion in the session; not implemented).
- **Way of working:** agy (Antigravity CLI) and coding subagents build; the main session briefs and verifies. agy runs headless with `--mode accept-edits --settings .agy-briefs/settings.json` (a narrow command allowlist; `.agy-briefs/` is excluded locally).

## FPGA-first direction, 2026-12-02: read this before the older plan

- **Product focus:** Agent Bench is now focused on local-first AMD/Xilinx FPGA engineering: verified RTL, Vivado, Vitis HLS, AXI, fixed-point and DSP pipelines. GPU, DPU/AI accelerator, SmartNIC/networking, separate DSP and quantum work are deferred and maintenance-only for now.
- **Primary HDL and projects:** SystemVerilog is the implementation and fixture priority. The private target RFSoC board is the first real-hardware acceptance flow. PyRPL-style mixed Python/RTL DSP projects are the second priority, especially register-map synchronization and bit-true fixed-point behavior.
- **Model policy:** Gemma results are development and baseline measurements only. Acceptance must be rerun on Qwen 3.7-class open models on the server; those acceptance runs have not yet been completed.
- **Authoritative next plan:** [`docs/FPGA-ROADMAP.md`](docs/FPGA-ROADMAP.md). It records the current gaps, acceptance criteria, evaluation policy and ordered work queue. The older `docs/plan-big-models.md` remains useful history for features already built, but it no longer sets product priority.
- **Next milestone:** reliable debugging of existing RTL. Plan item 12 is no longer on hold. Start with reproduce-before-edit, failure classification, first-mismatch evidence, the smallest coherent repair, the original reproduction, and regression gating.
- **Next concrete work:** define the debugging workflow contract and fixtures, then add held-out always-zero, one-cycle-shift, signed/fixed-point and stuck-FSM defect families. Do not start the licensed Vivado optimization loop until this milestone has measured acceptance evidence.
- **Deferred:** item 10b (Copilot MCP), enterprise RAG, general editor expansion and new non-FPGA domain features unless they directly unblock an FPGA acceptance criterion.
- **Keep the baseline:** Gemma 4 E4B held-out VerilogEval is 64/117 (54.7%) through the harness versus 49/117 (41.9%) raw, with median time 18.3 s versus 3.7 s. This is specification-to-RTL evidence only; debugging, timing, BD and HLS suites still need to be created.
- **Implemented and measured on 2026-12-02:** `c2732a7` adds the fail-first `expectFailure` command gate; `98655d8` adds bounded SystemVerilog driver tracing and the debugging skill; `59ff68f` adds two opt-in debug workflow starters; `1bda049` adds four held-out SystemVerilog defect families with private checks; `ae2b294` adds `VerificationSummary` (`src/fpga/evidence.ts`) for `WorkflowsScreen`. Live `local12` (`gemma4-12b-ctx16k`) baselines recorded in [`docs/rounds/2026-12-02-fpga-baseline.md`](docs/rounds/2026-12-02-fpga-baseline.md) (`e45dbd7`), with harness fixes `a6c08dd` and `3aaae1f`:
  - `rtl-debug` (4 tasks): `raw` 4/4 PASS (83.8–98.0 s); `harness` 1/4 gated PASS (`always-zero` PASS in 110.2 s with `wf=done`; `fixed-point` timed out in `reproducer` at 180.2 s; `one-cycle` failed in `repair`; `stuck-fsm` had `privateVerdict=PASS` but timed out in `repair` at 358.9 s before final gates).
  - `pyrpl` (8 tasks): `raw` 1/8 PASS; `harness` 3/8 PASS (`pfd-width`, `product-truncation`, `xor-seed-load` gained over raw; `clip-direction` regressed; `symmetric-clipping` and `unity-width` timed out at 300 s).
  - Next gaps: step timeout budgets / faster local serving for multi-step `rtl-debug`, directed simulation self-checks for `pyrpl` edge cases, and wiring the unified FPGA evidence schema across `Work`, `Trace`, and `Evals`.

## Branch `master`, 2026-12-01: read this first

- **State:** the work is on `master` and pushed to GitHub (`SiddharthaKR/agent_bench`); `origin/master` was at 271fae0 (in-app Help) when this section was written. `big-models` was merged into `master` on 2026-11-29 (30773f0). The last full check, on 2026-11-30 after the Linux setup round, was root and web tsc clean, `web:build` ok, and 1,406 tests passing (204 files, run serially with Icarus on PATH and `.claude/**` excluded).
- **Merged, not pending:** item 6 escalation (7c1ba63, merged 56f19d2) and item 10a cloud helper (56385c0, merged fe9fff8) are in `master`. The earlier note that item 6 is unmerged and that 10a has two type errors and two failing tests is out of date: `feat/escalate` and `feat/cloud` have nothing that `master` lacks, and `../Harness-cloud` is clean. Their worktrees (`../Harness-esc`, `../Harness-cloud`) and the `worktree-agent-*` branches under `.claude/worktrees/` can be removed once the owner agrees. `Harness-exp/*` (branches `exp/*`) is kept on purpose.
- **Plan items (docs/plan-big-models.md):** 6 escalation, 7 AI workflow drafts, 8 speculative decoding, 9 CSV summary and plots, 10a cloud helper, 11 `bench` terminal chat and 13 error library are built and merged. **10b (MCP server for Copilot) remains on hold. Item 12 (debugging flows) is reopened by the FPGA-first direction above** and is not yet in the code. Item 4 (enterprise RAG) remains deferred pending the API contract.
- **Built since the evening of 2026-11-29** (read from `git log`, checked against the code):
  - Chat: approvals in the chat with a per-session YOLO switch, Output shows completed command results, chat context extras (`+ Session`, `+ Notes`) are opt-in, panels can be closed, restored and resized (b3ddfec, c71af70, 1eea923).
  - Agents: searchable Enabled and Available lists and global skills by reference (`~/.agents/skills`, `~/.codex/skills`, repository and app-data `skills/`).
  - Traces: the Trace screen refreshes, follows the current chat and filters by model, agent, status, session and text; chat approvals, session id and speed are traced (ce57126, 79208fe).
  - Evals: one dashboard in `examples/eval`, starting at **Model and hardware** (latency, decode, prefill, concurrency; CSV, JSON, Markdown and HTML reports) and **Model quality** (Quick check, All tasks, Choose tasks); scorecards are single-model (4e63e53, b3ddfec, 63fe4b3).
  - Examples: terminal, packet capture and Wireshark workflow with a `network` agent; RTL simulation and waveform workflow (31d0250 and fixes).
  - Linux: `scripts/linux/setup.sh`, `build-desktop.sh`, `install-desktop-entry.sh`; the menu-started app finds Icarus and Vivado; HOWTO has the steps (3e6ad88, e158755, 5d523c1, e8cb561).
  - Web and desktop in step: `web/dist` rebuilds when older than `web/src` for both `npm run desktop` and `npm run app` (804b3a9).
  - In-app Help reference (271fae0), try-both saving both sides as sessions (c4e1ea8).
- **Docs brought up to date on 2026-12-01:** README, HANDOFF, ARCHITECTURE, GLOSSARY, usage, server and plan-big-models. GUIDE and HOWTO were already current.
- **Untracked in this checkout (left alone):** `autoresearch/` (a clean clone), two error-library candidates `library/errors/cand-*.json` made by runs, and `workflows/tutorial-counter-5.json` and `-6.json` made by the Workflow tutorial.
- **Only the owner can do:**
  - Run `scripts/linux/setup.sh` and `build-desktop.sh` on .126 and .187 (the Linux build has never been run there; `.deb` may need `author` in `package.json`; the `--no-sandbox` decision is open, see `docs/rounds/2026-11-30-linux-setup.md`).
  - Big-model runs on the Mac Studio (VerilogEval dev with escalation and speculative decoding; compaction check per model; Phase 1 numbers). Gemma 4 26B on the office server has still not been run with this harness.
  - Private target RFSoC timing at 250 MHz (needs the matching synthesis licence).
  - The enterprise RAG API contract, SearXNG and n8n addresses, the real Copilot CLI check of the cloud helper (not installed on the laptop; only a fake runner was used), a live `bench` model turn, network tools on real servers, CVDP with Docker.
- **Office cloud models:** GitHub Copilot (Copilot CLI) and the Gemini API; no Claude or Codex.
- **Way of working:** unchanged from the sections below (stage named files only while a builder edits the same checkout; agy or other coding-agent builders work test-first in worktrees; the main session briefs and verifies).

## Branch `big-models`, 2026-11-29 (evening)

- **State:** items 6, 9, 10a, 11 and 13 are built and merged on `big-models` (local, not pushed). Plan items 6–13 are now done except **10b and 12, on hold by the owner**. At e177b53, root and web tsc are clean, `web:build` passes, and the full suite passes (1,338 tests, 192 files) when run serially with Icarus on PATH.
- **Also merged:** approvals moved out of the editor (82b6a64). Commands (run_shell, ask_agent, host and remote net tools) wait in the chat on their step with Run/Skip. A new file opens in its own "New" tab, and an edit to an existing file shows only on that file's tab. Also a new app icon and web favicon (641ea8b).
- **Way of working now:** Coding subagents build, and the main session briefs and verifies. Agent worktrees under `.claude/worktrees/` were cut from `master`, so the agents reset them to `big-models` first. Check the base when starting new ones. Vitest picks up `.claude/worktrees/**` unless excluded; run `npx vitest run --exclude ".claude/**" --no-file-parallelism` with `C:\iverilog\bin` on PATH. Several tests time out when agents load the laptop and pass when rerun alone.
- **Not yet tried live:** `bench` with a real model turn, and the cloud helper with the real Copilot CLI (not installed). Item 13's 28 sourced seeds are candidates, so they show only after a fresh run confirms them.
- **Traces for normal chats (fixed and checked in the app at 17:20):**
  - A chat's trace shows its task and "running" while a turn runs, and it records the session id, context tokens and speed.
  - Approvals are traced as rows, for example "asked: Run command echo trace-check → pending", then "→ accepted".
  - VerilogEval agent traces under `runs/verilog-eval*` are listed (the list shows at most 200 runs).
  - A session reopened after a server restart no longer replays its old approvals and reads as ended (79208fe). It still gets an empty trace folder.
  - The trace speed covers the whole turn, including time spent waiting for an approval, as the walkthrough line always has. It reads lower than the chat panel's per-call speed.
- **Try-both (f9c058c):** both sides are saved as sessions, and each is marked kept or discarded. The Keep A / Keep B buttons now enable once both sides finish. This was an older bug: `done` never became true. Kept sides are not continuable from the session list, because their temp folders are deleted.
- **Tests at 79208fe:** root and web tsc are clean, and the full suite passes (1,343 tests, 193 files).
- **Cleanup when convenient:** these are merged and can be removed once the owner agrees:
  - the `../Harness-esc` and `../Harness-cloud` worktrees;
  - the agent worktrees in `.claude/worktrees/` and their `worktree-agent-*` branches. Their `node_modules` are links into the main checkout: unlink them with `cmd /c rmdir` before removing.

  `../Harness-md` is still on disk.

## Branch `big-models`, 2026-11-29 (14:30)

- **State:** `big-models` at ab84e9e passes both type checks and the full suite (1,205 tests) in a clean copy. Local, not pushed.
- **Since the afternoon section below:** everyday fixes from real app use (f4d1c12: file tree, tabs, Icarus PATH on Windows, desktop settings across ports, icons, tutorials incl. network/Wireshark and RTL waveform); item 7 AI workflow drafts (0ad1a80); item 8 speculative decoding when compatible, off by default (ab84e9e); the small-file "rewrite the whole file" rule is off by default (eb554c7) and live thinking is folded (a4a51b8).
- **Waiting to merge:** item 6 escalation, committed as 7c1ba63 on `feat/escalate` (`../Harness-esc`); tests pass. Merge after item 9 is committed here (both touch `src/session.ts` and others).
- **In progress here (uncommitted):** item 9 CSV summary and plots (`src/calc/csv.ts`, `src/tools/csv.ts`, `web/src/work/PlotChart.tsx`, plot export). Builder briefs for items 8–13 are in `briefs/` (untracked).
- **Unfinished:** item 10a cloud helper on `feat/cloud` (`../Harness-cloud`), not committed: 2 type errors in `src/cloud/providers.ts`, 2 failing tests about keeping credentials out of the cloud log; the Copilot CLI is not installed on the laptop (only tested with a fake runner).
- **Not started:** items 10b, 11, 12, 13 (all decided in docs/plan-big-models.md).
- **Cleanup done:** worktrees and branches `feat/md`, `feat/lib`, `feat/n4` removed; the folder `../Harness-md` is still on disk because a program holds it open (git no longer tracks it; delete it after closing that program). `Harness-exp/*` kept on purpose.
- **Measurements today (E4B, laptop):** compile after edit, Z2 and F2 gave no gain; the cold testbench cuts wrong answers. docs/rounds/2026-11-29-quick-runs.md.

## Branch `big-models`, 2026-11-29 (afternoon)

- **State:** local, not pushed (push only when the owner says so). About 1,155 tests pass.
- **Built and merged today:** Markdown in chat and `.md` preview; shared tool and MCP library; private target RFSoC ASG/scope example workflow and skill; README restore steps for examples and workflows; Vivado IP lookup (`ip_search`, `ip_pins`, `ip_params`) and IP pins up front; turning single workflow steps off; Open in GTKWave; Vivado log digest; compile after edit (off by default after measurement); all harness switches in one gear "Harness" group; network tests N1–N4 (`host_*`, `net_*` tools, safety check, results card, Save run, compare, Wireshark button, `examples/network`); workflow dropdown with search and groups, with a real `group` field.
- **Paused by builder quotas, resuming from their uncommitted work:** item 7 AI workflow drafts (in this folder), item 6 escalation (`../Harness-esc`, `feat/escalate`), item 10a private cloud helper (`../Harness-cloud`, `feat/cloud`). Briefs: `briefs/item7-workflow-drafts.md`, `briefs/item6-escalate.md`, `briefs/item10a-cloud-helper.md`.
- **Planned and fully decided (docs/plan-big-models.md "Next"):** 8 speculative decoding only when compatible (off by default); 9 CSV summary, plots (line, step, scatter), lock Y axis, grid, high-resolution light PNG; 10b MCP server for Copilot and cloud-in-charge mode; 11 terminal chat `bench`; 12 debugging flows (reproduce then fix; output is zero, find where); 13 error library with seed list (Verilog/SV, Vivado, BD, Vitis, private target RFSoC/RFDC, PyRPL/DSP numerics), hints in every flow, debug advisor only in debug flows.
- **Measurements:** `docs/rounds/2026-11-29-quick-runs.md` (E4B, laptop): compile after edit no gain; Z2 26 vs 27 control (no gain, fewer time-outs); F2 rerun pending.
- **Research:** `docs/research/2026-11-29-assessment.md` (what helps local models; what to reuse from the earlier private target RFSoC harness), `docs/research/2026-11-29-rtl-debugging.md`.
- **Only the owner can do:** big-model runs on the Mac Studio and .126; network tools on real servers; private target RFSoC timing at 250 MHz (needs the matching synthesis licence); enterprise RAG contract; SearXNG/n8n addresses; Linux AppImage; CVDP with Docker; push.
- **Office cloud models:** GitHub Copilot (Copilot CLI) and the Gemini API; no Claude or Codex at the office.
- **Lessons:** stage named files only when a builder edits the same checkout (a `commit -a` swept unfinished N1 code into plan commits); `*.log` in `.gitignore` had hidden test fixtures (now un-ignored under `test/fixtures`).

## Branch `big-models`, 2026-11-29 (morning)

- **State:** every planned phase is built and merged on `big-models` (local, not pushed; push only when the owner says so). The full suite passes (about 1000 tests) and every UI change was tried in the app; the local Gemma model was used for live checks.
- **What changed on 2026-11-28 and 29, and what comes next:** `docs/plan-big-models.md`, sections "Added on 2026-11-28 and 29" and "Next (planned, in order)".
- **Being built in worktrees (agy), to be reviewed and merged:** `../Harness-mem` (`feat/memory`: project notes, "Continue from", session chips) and `../Harness-research` (`feat/research`: web and office knowledge research agents, all off by default). Briefs: `briefs/memory-notes-sessions.md`, `briefs/research-connectors.md`.
- **Then:** wire in the Markdown renderer (`web/src/markdown.tsx`) for chat answers and a `.md` preview, then the tool and MCP library.
- **Only the owner can do:** server checks on .187 (Mac) and .126 (A100), the Linux AppImage, CVDP with Docker, the enterprise RAG API contract, SearXNG/n8n addresses.
- **Keep:** `exp/Z2` and `exp/F2` worktrees (built, not yet scored; see the autoresearch section below). Merged builder worktrees (`Harness-fix/*`, `Harness-idea/*`) can be removed once the owner agrees.
- **Lessons:** browser checks that delete or rename must act only on throwaway items picked by id (an untracked workflow was deleted by a text match and restored from a copy).

## Autoresearch series nov22 with Gemma 4 12B (2026-11-22 to 11-23)

- Report: `docs/rounds/2026-11-23-autoresearch.md` (results, lessons, plan). Ideas and status: `docs/rounds/ideas.md`. Method: `briefs/autoresearch.md`.
- Owner's goal for this series: one harness that scores fully on VerilogEval, with industry-standard RTL (accuracy and the lint/synthesis gate first), without taking long. RTL is the deliverable; tests only from a helper (cold testbench by a coding agent, never scored).
- Best so far is still the unchanged harness: dev 28 and 29 of 39 with Gemma 4 12B (raw 12B: 21). Six ideas tried, none kept (V, W, X, Y, cold testbench, X + cold testbench).
- Noise: 5 of 39 problems flip between identical runs; keep bar is mean baseline + 3 (31).
- Built, checked, not scored: Z waveform table (`exp/Z2`), F fast start (`exp/F2`). The next session starts with these two runs; commands are in the report.
- Start the development assistant with `CLAUDE_CODE_DISABLE_BG_SHELL_PRESSURE_REAP=1`; score with `examples/eval/scripts/ar_run.sh` (unloads the model after every problem to keep memory low).
- Branch `autoresearch/nov22` is local, not pushed.

## Task Z result (2026-11-16, run by a coding agent, checked by the reviewer)

- Noise on dev: the same harness code scored 22, 24, 25 of 39 (mean 23.7); raw 17 to 20 (mean 18.5). A change smaller than 3 problems is not evidence; yesterday's 27 was a lucky run.
- Kept: a third final-compile round showing only the exact error line; the "two drivers" hint once per file. No measured gain (24, 25 of 39); harmless and tested.
- Reverted: clearer skill descriptions. Unfitting skills were loaded more often (49% against 43%), probably because the always-on prompt still names counters under reset-and-state.
- Truth-table self-check (task Z3, 2026-11-17): built, then discarded. It accepts 1 of all 156 VerilogEval specs and 0 of 39 dev specs, so it never fired. Report: `docs/rounds/2026-11-16-2.md`.
- Next: wrong logic that compiles is still the largest failure group, mostly state machines and other clocked logic. A useful behaviour check must handle clocked designs, for example two drafts simulated against each other on random inputs.
- Tuning script fails at start on this PC (tsx: os.userInfo ENOMEM); the run used a workaround. Needs a look.
- Report: `docs/rounds/2026-11-16-1.md`. 550 tests pass.

Written 2026-11-16. Read this first, then `PLAN.md` for the full history and tables. "Agent Bench" is a working name.

## Experiments 2026-11-17 (6 ideas, 3 dev runs each)

None cleared +3 over baseline ≈24/39. Review gate 24.0, review+thinking 22.7, harness-chosen skills 25.0 (half the time), golden-model diff 25.7 (fewer wrong answers, more timeouts), plan-first 22.3, split workflow on old easy task 0 of 5. Only the `write_file` placeholder guard was merged. Details: `docs/rounds/2026-11-17-experiments.md`; code in `Harness-exp/{A,C,D,F}` (branches `exp/*`).

## Goal (owner's words)

"Produce correct, industry level, speed, fpga code workflow using this tool for local models by repetitive improvement."

Priorities he set, in order: correct RTL first; speed; the testbench matters little when the RTL is right; MCP and other extras are low priority.

## Where everything is

- Repository: this folder, GitHub `SiddharthaKR/agent_bench`.
- Branch `master` holds everything and is pushed (since 2026-11-29). `ui-work-workflows` and `autoresearch/nov22` also exist on GitHub. A push needs the owner's approval.
- Old harness with hidden judges: `<ai_demo>`. Never open `harness/judge`.
- VerilogEval: cloned into `external/verilog-eval` (not committed), commit c498220; 39 dev and 117 held-out problems.
- Run folders and recorded results: `runs/` (not committed). Saved comparison tables: `docs/rounds/`.

## Measured results (Gemma 4 E4B on Ollama, this PC)

VerilogEval, same model, thinking off:

| Set | Raw model (one request) | Harness | Note |
|---|---|---|---|
| Held-out, 117 problems | 49 (42%), median 3.7 s | **64 (55%)**, median 18.3 s | Unbiased: nothing was tuned on these |
| Dev, 39 problems | 15 (38%), median 4.4 s | 27 (69%), median 18.9 s | Tuned on, so an upper estimate |

Held-out detail: 22 problems pass only with the harness, 7 only raw. Raw has 29 compile errors, the harness 2. The harness has 10 time-outs at 120 s, raw none. One run each; repeated dev runs varied by two or three problems.

Our own tasks, `fpga-fast` workflow: tuning set (gain, counter, fir4) 6 of 6; held-out set of six, measured once on an earlier commit, 9 of 12 (easy 4 of 4, medium 5 of 8).

Old harness easy task with the hidden judge: **0 of 30** with E4B. The data path is right in some runs and the register read-back in others, never both. The harness faults this task exposed are fixed. The real target, Gemma 4 26B on the office server, has **not been run** with this harness.

## What the harness does now (the parts that produced the gains)

- Plain-text tool calls, small prompt, context kept to a few thousand tokens.
- Skills loaded on demand: fixed-point, bus-registers, reset-and-state; a short always-on rules skill.
- Hints under failures: late output, x values, undriven output, unsigned limit, declarations inside a block, minus sign inside a sized constant (also repaired on save), include, unsized constant in a concatenation.
- Interface check: the design's ports against the spec's header or bullet list.
- No testbench unless the task asks for one; when it does, `tb_skeleton` generates it and `tb_checks` fills in the checks.
- A run cannot end on a design that was never compiled.
- Register read-back check built from the spec's register map (one bus convention, the old harness's).
- Quality gate (`npm run quality`), separate from pass or fail.
- Workflows with real retries, per-step time limits and thinking settings; protected files.
- `ask_user` tool: built, not yet given to the FPGA agent.

## How the work is done

- A coding agent runs whole improvement rounds from `briefs/round.md` and writes `docs/rounds/<date>-<n>.md`. Start it with `< /dev/null` or it waits on input. It has its own usage limit.
- Owner's rule: "Always guide and verify agent work." Nothing from the agent is committed before the type check, the tests and `examples/eval/scripts/check_evals.sh` are rerun, the change is tried on a real case, and its numbers are re-measured.
- Scoring runs use a frozen copy of a commit (a git worktree), so edits cannot disturb a run. The local model is shared: one scoring run at a time.
- Tune only on: VerilogEval dev, our three tuning tasks, the old harness's easy task. Held-out sets are measured, never read for tuning.
- Tests need Icarus on PATH (`C:\iverilog\bin`); 546 pass.

## Next steps, in order

1. **Owner: run on the server with the 26B model.** `docs/server.md` and `docs/verilog-eval.md` have the commands. First the raw and harness VerilogEval runs on dev, then the old harness's easy and medium tasks. This answers the main open question: how much of today's limit is the small model.
2. **Harness time-outs on held-out (10 of 117).** Seven problems passed raw and failed with the harness. Find out on the dev set what the agent does after a correct first write; do not read the held-out traces.
3. **Agent round 2** from `briefs/round.md`. Baseline: dev 27 of 39, median 19 s (commit c7778f9). Largest remaining groups on dev: state machines and reset timing, Karnaugh maps and vector order.
4. **Decide the default for spec-only tasks:** single agent with thinking off is the measured best (thinking on gave no gain and was 60% slower).
5. **Comparisons not yet run:** comment policies (`style-no-comments`, `style-header-comment`), `plan-first`, the descriptive topic skills. All can be preloaded with `-k`.
6. **Give the FPGA agent `ask_user`** and one prompt line; check on the Work screen that the question card works. Not yet looked at in the browser.
7. **Old harness medium task** has never been run.
8. **Low priority:** MCP card on the Agents screen not checked in the browser; desktop look of the screens not reviewed by the owner.

## Decisions waiting for the owner

- Push `ui-work-workflows` to GitHub?
- The "no testbench unless asked" rule is enforced by the harness for every agent. Keep it always on, or make it a setting per agent or workflow?
- A co-simulation tool that checks a streaming block against the task's bit-true Python model, so the model need not write a testbench. Not started.
- Show the raw test in the app's Workflows list? It needs a new "plain model request" step type. Saving the harness test as a workflow is small and needs no decision.
- Negative sized constants are repaired on save, with a note to the model. Keep, or hint only?

## Commands

```bash
npm test
```

```bash
npm run app -- --folder <project folder>
```

```bash
bash examples/eval/scripts/verilog_eval_raw.sh dev -s local-fast
```

```bash
bash examples/eval/scripts/verilog_eval.sh dev -s local-fast -t 120
```

```bash
node examples/eval/scripts/verilog_eval_report.mjs --compare <harness folder> <raw folder>
```

```bash
bash examples/eval/scripts/eval_set.sh tuning -n 2 -s local -w workflows/fpga-fast.json -t 150
```

```bash
bash examples/eval/scripts/h_task.sh /path/to/ai_demo easy office "<model id>" -n 3 -t 300
```
