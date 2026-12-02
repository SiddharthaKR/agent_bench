# Vitis HLS held-out references, 2026-12-03

Tool: Vitis 2025.2 (`vitis-run`, `v++`), part `xcku3p-ffva676-1-e`, clock 10 ns (2.7 ns uncertainty, 7.3 ns budget). Windows laptop; one run each via `examples/eval/test/hls-references.test.ts` (csim + csynth per check; each task runs the starting design and the reference).

| Task | Starting design | Reference fix | Reference result |
| --- | --- | --- | --- |
| dot-accumulator | csim FAIL (got -12832, expected 2215392) | widen accumulator to `int` | PASS, II 1, latency 69 cycles, LUT 86, FF 51, DSP 1, BRAM 0 |
| float-accumulate | csim PASS, csynth FAIL: estimated clock 31.451 ns exceeds 7.3 ns budget; explanation names loop-carried dependence through `acc` (LUT 284, FF 222, DSP 2, II 1, latency 67) | 8 partial accumulators plus unrolled final sum | PASS, II 1, latency 111 cycles, LUT 800, FF 686, DSP 2, BRAM 0 |
| window-ports | csim PASS, csynth FAIL: II 2 exceeds 1; explanation names memory ports on array `a` (LUT 191, FF 89, latency 130) | `ARRAY_PARTITION variable=a cyclic factor=2` | PASS, II 1, latency 67 cycles, LUT 267, FF 38, DSP 0, BRAM 0 |

Notes: in 2025.2 an unmet loop-carried dependence shows up as a clock-period violation at II=1 (warnings 200-886/887/871), not as Final II > Target, so the check also requires the estimated clock to meet the budget. cosim (about 80 s) and package (about 26 s) were exercised once on a small kernel; their logs are fixtures in `test/fixtures/hls/`. cosim and export_ip are not part of the held-out checks. Not measured: numerical accuracy beyond exact csim match; Linux.
