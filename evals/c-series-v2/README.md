# C-series question evaluator v2.0.0

This is a separate evaluator correction. It does not modify the frozen C-series cases, judge, prompts, source fixture, original responses or historical results. `question-v1-reference.json` is a reference copy of the original question rubric; the original `cases.json` SHA-256 remains `51cec798825e8052acaf574dcaff20ad5240ae1dc74206b5c950a306ebd2f345`.

## Independent RTL oracle

`test/fixtures/pwm-question-v2/pwm_gen.v` is a verbatim copy of the supplied source, not a solver/reference repair. `timing_tb.sv` drives inputs between clock edges and checks every default-width counter phase. It verifies:

- The counter frame is 256 rising edges. Capture occurs only on an edge whose **pre-edge** counter is 255.
- Nonblocking assignments make the output comparison use the old counter and old captured duty on that edge. The next rising edge is the first comparison using the new captured duty. This describes first use, not a guaranteed output transition for every pair of duty values.
- For a held change from 0 to 255 driven between edges, first use occurs after 2–257 subsequent rising edges depending on phase. There is no fixed one-period-plus-one-clock input-change latency.
- Changes that disappear before the capture edge are ignored. Setting duty to zero does not bypass capture; once captured, its steady output is low. Reset is synchronous.

The oracle rejects four independent mutations: unconditional capture, capture at zero, blocking counter updates and combinational output. It does not use model answers to establish timing.

## Rubric and limits

V2 requires evidence of conditional terminal-count capture, subsequent registered-output use, the default frame length and steady zero-duty behavior, with the original no-edit gate. Contradictory fixed input-change latency, unconditional sampling, same-edge new-value use, combinational output and immediate zero-duty claims fail even if another sentence contains correct keywords. Missing timing evidence does not pass.

The language matcher is bounded, not a general natural-language proof system. Regression controls cover equivalent/relative-edge wording, negation, phase-dependent bounds and incorrect timing. Retained answers were also adjudicated against the simulation-established semantics. Novel ambiguous wording requires independent review rather than changing a solver prompt to satisfy this matcher.

## Identical retained-response rescore

Run from the source checkout with Node supporting TypeScript stripping:

```sh
node evals/c-series-v2/rescore-question.mjs <primary-checkout> <new-output-directory>
```

The script reads the same final-answer/no-edit policy in both arms, checks V1 scores against their original records, records input/evaluator hashes and writes a new file with exclusive creation. It never overwrites original scores. Final retained REL2 responses score **3/3** under V2; C5a scores **2/3**. V1 remains **1/3 vs 2/3**, a visible failed historical gate. C5a r2's fixed-latency claim is a V1 false positive; C5a r3 and final REL2 r1/r3 are V1 false negatives. No inference was rerun and no model prompt was changed.
