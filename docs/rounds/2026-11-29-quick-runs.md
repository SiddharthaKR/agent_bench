# Quick laptop runs, 2026-11-29 (Gemma 4 E4B, VerilogEval dev, 120 s per problem, one run each)

Owner's rule: laptop runs about 30 min each; real quality is judged on the Mac Studio. One run per variant: differences of 3 or less of 39 are noise.

| Run | Commit | Passed | Median | Notes |
|---|---|---|---|---|
| base (autoresearch base) | 2ed2ed0 | 25 | 23.1 s | MISMATCH 13, TIME 1 |
| F2 fast start | 56e2253 | 15 (broken run) | — | 23 problems NO_FILE with 0 tool calls: the model server stopped answering mid-run; not a valid score |
| F2 fast start, rerun | 56e2253 | 23 | 24.4 s | MISMATCH 13, TIME 1, COMPILE_ERROR 2; 19 min |
| compile after edit off | 93668ac | 25 | 24.2 s | MISMATCH 12, TIME 2 |
| compile after edit on | 8fda347 | 22 | 23.7 s | MISMATCH 15, TIME 1, COMPILE_ERROR 1 |
| cold testbench control | db10ab0 | 27 | 26.8 s | MISMATCH 4, TIME 8 |
| Z2 waveform table + cold testbench | aaa9730 | 26 | 22.0 s | MISMATCH 5, TIME 6, COMPILE_ERROR 1, NO_FILE 1 |

## Reading
- **Compile after edit:** no gain (−3, at the noise edge), no time saved. Decision: off by default (commit 714ecbc); the gear switch turns it on.
- **Z2 waveform table:** no gain over its control on E4B (26 vs 27). Time-outs fell (8 → 6) and the median got faster (26.8 → 22.0 s), so the table may help the model move on, but not enough to pass more. Keep `exp/Z2` unmerged; re-measure on a big model on the Mac Studio, where reading a table is easier.
- **Cold testbench (from a stronger writer):** again cuts wrong answers (MISMATCH 4 against 12–15 without), but time-outs rise (8). Same pattern as with 12B on 2026-11-23.
- **F2 fast start:** 23 vs base 25, median 24.4 s vs 23.1 s: no speed gain and no accuracy gain on E4B. Keep `exp/F2` unmerged; not worth more laptop time.

## Fixed during these runs
- The VerilogEval result recorder path after the eval move (f76c138): runs at current commits recorded nothing before.

Logs: `runs/quick-2026-11-29/*.log` (not committed).
