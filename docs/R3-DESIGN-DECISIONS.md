# Agent Bench R3 design decisions and results

**Scope.** This is a historical snapshot of the FPGA repair work on `r3/daily-fpga-agent` through `12b5fd2`. The [improvement plan](HARNESS-IMPROVEMENT-PLAN.md) owns current priorities. The commit IDs below refer to R3 history. This document does not merge those implementations into master.

**Main result.** In `l-oss10`, GPT-OSS 20B repaired a synchronous FIFO on its first edit. Independent simulation, project regression and real Vivado 2025.2 synthesis passed on the same candidate. Apply was declined and the original project stayed unchanged. This establishes one successful repair of an existing design. Repeatability, routed timing, bitstream generation and hardware operation were outside that result.

## Decisions worth preserving

| Decision | Evidence and limits |
|---|---|
| Keep FPGA Agent and Factory separately selectable. Pass reviewed findings to the repair worker only when their source revisions still match. | `899f07a` tested handoff isolation and stale findings. Findings carry no edit or build authority. The Agent declined the investigation in `l-oss10`, so that success gives no evidence of live handoff delivery. Standalone Factory remains useful. |
| Work on an isolated copy. Enforce stage limits through retries and keep application of a diff separately approved. | `3105a2f` bounded repair jumps. `714c0a3` added pause and restart support. `64e1887` fixed a build whose own generated reports invalidated the candidate. Keep real source changes subject to freshness checks. |
| Reuse existing navigation. Accelerate eligible exact searches through `search_code`. | Existing `repo_map`, `trace_drivers` and search answered the sampled structural questions. A separate `rtl_map` was unnecessary on those cases. Optional ripgrep prefilter `ac8058c` gave 1.74–1.99× median whole-tool speedup on a controlled 3,000-file project. TypeScript retains matching and fallback. This measures search latency only. |
| Validate the reproducer and the repair independently. | In `l-oss3` weak checks accepted a wraparound error. In `l-oss6` a racy bench rejected a correct repair after reading unknowns. `47f8712` and `76eae6b` added evidence checks and separated incomplete coverage from an RTL failure. A compile or synthesis pass cannot demonstrate behavior. |
| Reuse a matching protected baseline before asking a model to write another bench (S1). | `d0f0a31` skips the writer and reproduction steps. `460863d` binds reuse to this run's recorded evidence. `b246d65` distinguishes preference from prohibition. The same protected check must pass on the repaired candidate. Both `l-oss9` and `l-oss10` skipped the writer live. |
| When evidence is missing, generate the bench structure and constrain the model to stimulus and checks (S2). | `bf84a33` reuses the testbench tools for supported synchronous RTL. The harness owns declarations, clock/reset, sampling and comparison. Offline replays covered the scaffold. The successful live trial exercised S1, leaving S2 live validation open. |
| Deliver the validated mismatch directly and pair rejected edits with their own failures. | In `l-oss9` the first worker never opened the evidence file. Later feedback duplicated a diagnostic and lost an earlier failure after rollback. `a588560` delivered the original symptom once. `31ba698` tied earlier attempts to saved diffs and outcomes. Offline replay confirmed delivery. The first-edit live success did not exercise retry history. |

## What changed between the matched runs

Both trials used GPT-OSS 20B on LM Studio with 16,384 loaded context, the same request, depth-16 public scoreboard, retry budget and synthesis-only approval. The disposable project included that scoreboard. Projects without comparable coverage may behave differently.

| Measure | l-oss9 | l-oss10 |
|---|---:|---:|
| Validated baseline mismatch included in first repair prompt | No | Yes |
| Repair attempts | 3 rejected | 1 accepted |
| Model requests | 20 | 15 |
| Output tokens | 6,484 | 2,272 |
| Elapsed seconds | 578 | 307 |
| Real Vivado synthesis | Never reached | Passed |

The original defect asserted full with 15 entries stored in a 16-entry FIFO. The successful edit compared the address bits and wrap bits for this power-of-two design. The scoreboard recorded 1,136 writes and 71 wraps. The project bench `tb_stream_top` also passed. Vivado ran `synth_main` and reported a synthesized design. Do not embed this fixture's solution in worker guidance.

The runs show a difference in cost and outcome. One matched pair cannot identify the cause or predict savings on other tasks. The failed run never incurred synthesis cost. See `d40db52` and `bb96a1d` for the trial records.

## What still needs evidence

- **Repeatability first.** The plan at `12b5fd2` calls for two fresh matched GPT-OSS passes before local Qwen and H6. Keep failures visible. Preserve the original project, solver budget, independent checks and approval scope. Record any change of configuration separately.
- **Agent and review.** Investigate the read-only refusal and one review tool error. The focused regression was 958/959 with a reported pre-existing default-profile failure. Both typechecks passed.
- **Model deployment.** Use the installed Ollama `qwen3:8b` locally after confirmation. Check served context and thinking behavior. Reserve Qwen4 for the later LM Studio server trial. Keep model-host and verification-host evidence separate. Native Linux, Windows and WSL are distinct execution environments.
- **Optional verification.** The WSL SymbiYosys pilot recorded in `30939c7` caught four injected faults and three wrong repairs at depth 4. At depth 16 the proof remained inconclusive after 900 seconds. Keep the actual-depth scoreboard. Evaluate cocotb for numerical checks and Yosys for early estimates under the existing plan. Neither establishes Vivado sign-off.
- **Further guidance.** Additional hints and RTL context remain conditional. Check what the worker received and measure one change at a time before expanding prompts.

To recover the frozen evidence from a checkout containing R3 history, run `git show 12b5fd2:docs/HARNESS-IMPROVEMENT-PLAN.md` and search for the trial ID. Keep private traces and user project files out of the repository.
