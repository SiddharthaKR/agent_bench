# REL2 question evaluator audit — v2.0.0

The prior qualification's semantic diagnosis was incorrect. The frozen V1 matcher rejected equivalent descriptions of maximum-counter capture and the subsequent registered comparison. It also accepted an incorrect fixed input-change latency. The original judge, fixtures, responses and historical scores are preserved.

## Simulation oracle

Real Icarus simulation of a verbatim copy of the supplied `pwm_gen.v` checked all 256 default-width phases. Capture occurs at pre-edge `cnt == 255`; nonblocking assignments leave that edge's comparison using old values. The following edge is the first comparison using the new capture. A held 0 → 255 input change driven between edges took 257, 256, 129 and 2 subsequent rising edges at counter phases 0, 1, 128 and 255 respectively. Thus input-change latency depends on phase. A zero input also waits for capture; a transient input absent at capture is ignored.

The checker rejected unconditional capture, capture at zero, blocking counter updates and combinational-output mutations. This establishes semantics independently of either model's answers. The frame length is 256 clocks; “first use” does not imply every duty change causes an output transition at that edge.

## Versioned correction and identical rescore

`evals/c-series-v2/` contains the separate evaluator, V1 reference and offline rescore script. It requires conditional capture and registered-output timing, retains period/zero-duty/no-edit checks, and rejects contradictory latency/update claims. Its wording matcher is bounded; novel ambiguous responses require review. `test/question-semantics-v2.test.ts` supplies 17 simulation/rubric controls, including explicit V1 false-positive/negative demonstrations.

| Retained response | Frozen V1 | Corrected V2 | Adjudication |
|---|---|---|---|
| C5a r1 | PASS | PASS | Boundary capture and next-cycle use |
| C5a r2 | PASS | FAIL | Incorrect fixed one-period-plus-one-clock latency |
| C5a r3 | FAIL | PASS | Equivalent maximum-count capture and registered update |
| Final REL2 r1 | FAIL | PASS | Maximum-count condition and following-clock effect |
| Final REL2 r2 | PASS | PASS | Capture at wrap and next-clock effect |
| Final REL2 r3 | FAIL | PASS | Equivalent capture and subsequent output update |

Frozen gate remains **REL2 1/3 vs C5a 2/3 — FAIL**. Separate corrected V2 adjudication is **REL2 3/3 vs C5a 2/3**. The same implementation/final-answer/no-edit policy was used for both arms; V1 recomputation matches the retained records. No prompts were tuned and no inference was rerun.

Evidence in the primary checkout: `runs/rel2-preview4-review-20261216/`, including red controls, simulation output, typecheck, original-file hashes and `question-rescore-v2.json` with evaluator/response hashes. The original cases SHA-256 remains `51cec798825e8052acaf574dcaff20ad5240ae1dc74206b5c950a306ebd2f345`. This evaluator correction does not qualify subsequent production changes or installed/server behavior.
