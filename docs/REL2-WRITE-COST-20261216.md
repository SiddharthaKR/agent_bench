# REL2 retained write-time diagnosis

Offline analysis only; no inference, changed prompts, increased budgets or replacement trials. Inputs are the three retained C5a write trials and the three retained Preview.4 trials from the completed integrated comparison. All six initial and final RTL submissions pass the independent 6,104-check target bench. Generated self-check failures are separate from target correctness.

| Cost / activity | C5a | Preview.4 |
|---|---:|---:|
| Active seconds | 1,293.6 | 1,774.6 |
| Completed response wall seconds | 1,217.302 | 1,645.670 |
| Recovered native-parser retry seconds, included above | 92.489 | 142.767 |
| Tool wall seconds, rounded trial totals | 10.1 | 16.2 |
| Request rows / completed responses | 71 / 66 | 78 / 73 |
| Edit calls | 26 | 27 |
| Simulation calls / failures | 25 / 24 | 23 / 22 |
| Initial request characters | 18,550 | 19,067 |
| Mean request characters, including retries | 24,391 | 26,152 |
| Visible reasoning characters | 0 | 0 |

The 481.0-second increase is dominated by 428.368 additional completed-response seconds. Tools add 6.1 seconds; the remaining 46.532 seconds are residual session time, including unfinished/aborted responses and orchestration, and cannot be attributed exclusively to context construction. Native-parser retries contribute 50.278 seconds of the response increase; they are not an additional additive cost. There are five retry rows per arm. Initial context grew 517 characters (2.79%); average context grew 7.22%, partly as a consequence of longer exchanges. Previous targeted construction measurements were 2–17 ms. Those CPU measurements do not establish an inference effect from context size.

Completed responses emitting edit calls account for **917.744 → 1,323.997 seconds**, a **406.253-second** increase. Responses emitting `run_sim` account for 119.053 → 123.924 seconds, separate from actual simulator execution below. The first RTL-write responses total 144.707 → 207.849 seconds; subsequent edit-call responses account for 773.037 → 1,116.148 seconds. These are response wall times classified by emitted call, including context processing and recovered retries, not isolated token-generation times. They identify repeated file generation as the dominant cost without assigning unsupported causality to prompt context.

C5a's third trial finished in 93.5 seconds; its other two reached approximately 600 seconds. Candidate trials took 600.2, 574.4 and 600.0 seconds. Thus this small historical comparison's regression is especially sensitive to one fast baseline repeat. It remains a measured regression, not evidence that it is random or harmless. Code active time over all twelve tasks was still 11.64% lower.

The repeated work is not expensive simulator execution: combined compile/simulation execution was 9.678 versus 15.322 seconds. Most cost is generating calls and edits between failing checks. Baseline edit targets are 26 RTL writes; candidate edits are five RTL and 22 testbench/other writes. Calls are counted, not unique changed file contents. Candidate `tb_skeleton` failures use module names where the existing contract explicitly requires source paths; inspection of the generated helper and contract does not establish a shared resolver defect. No module-name fallback was added. Independent target checks pass despite self-bench failures, so disabling checks or stopping after compilation would weaken existing validation.

No visible reasoning blocks occur; hidden server computation cannot be inferred from this. Recorded native-call time to first token includes buffering until complete call rendering, and response wall time includes recovered parser attempts. Therefore retained telemetry cannot reliably divide response time into prefill/context versus generation. Token totals mix server-reported and estimated usage and cannot support precise generation rates. Request traces store message counts and incremental `newMessages`, not full request bodies; the previous claim of a complete live request-body audit is withdrawn. The unread-answer context fix is covered by targeted tests, but that trace format alone does not prove every subsequent full body.

**Decision:** no additional runtime policy change is justified by these traces. Keep project context, tools, verification and budgets intact. The three reproduced release reliability defects were corrected separately. This diagnosis makes no write-speed improvement claim; the retained +37.18% write result remains visible. A same-host controlled performance acceptance check remains for server validation, with all trials retained. Do not spend another workstation batch to conceal this limitation.

Reproduction: private `runs/rel2-preview4-review-20261216/write-cost.mjs` writes `write-cost.json` from the retained request/event/result files without modifying them. Original files are protected by `frozen-hashes.json`; no private responses are committed. The original judge and comparison scores are unchanged.
