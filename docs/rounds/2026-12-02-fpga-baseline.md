# FPGA baseline runs, 2026-12-02 (Gemma 4 12B, `local12`)

Model: `gemma4-12b-ctx16k` via `local12` (`http://localhost:11434/v1`, `reasoning_effort: "none"`).
Tools on PATH: `C:\iverilog\bin` (`iverilog` / `vvp`).

## `rtl-debug` suite (4 held-out tasks, 300s raw / 420s harness)

| Task | Raw (`runs/fpga-baseline/rtl-debug-raw`) | Harness (`runs/fpga-baseline/rtl-debug-harness`) | Notes |
|---|---|---|---|
| `always-zero` | PASS (83.8 s, 1 call) | PASS (110.2 s, 11 calls, 9 tools, `wf=done`) | Full gated workflow passed after `a6c08dd`. |
| `fixed-point` | PASS (89.9 s, 1 call) | FAIL (180.2 s, 12 calls, 11 tools, `wf=failed` in `reproducer`) | Timed out at `reproducer` 180s step cap. |
| `one-cycle` | PASS (98.0 s, 1 call) | FAIL (362.3 s, 7 calls, 5 tools, `wf=failed` in `repair`) | Passed `reproducer` + `prove-failure`; failed in `repair`. |
| `stuck-fsm` | PASS (88.0 s, 1 call) | FAIL (358.9 s, 22 calls, 20 tools, `wf=failed` in `repair`) | `privateVerdict=PASS`, but `repair` timed out before final verification gates. |

**Summary (`rtl-debug`):** Raw 4/4 PASS (83.8–98.0 s); Harness 1/4 gated PASS (`always-zero`).

## `pyrpl` suite (8 tasks, 300s budget, `--source pyrpl=...\vendor\pyrpl\pyrpl\fpga`)

| Task | Raw (`runs/fpga-baseline/pyrpl-raw`) | Harness (`runs/fpga-baseline/pyrpl-harness`) | Notes |
|---|---|---|---|
| `clip-direction` | PASS (107.3 s, 1 call) | FAIL (82.5 s, 3 calls, 2 tools) | Harness failed check at `-128` (`tb.sv:5`). |
| `lehmer-decimation` | FAIL (184.4 s, 1 call, `COMPILE_ERROR`) | FAIL (149.4 s, 3 calls, 2 tools) | Harness compiled, failed `cadence` (`tb.sv:6`). |
| `pfd-hold-rails` | FAIL (176.7 s, 1 call) | FAIL (118.0 s, 3 calls, 2 tools) | Both failed `positive rail` (`tb.sv:6`). |
| `pfd-width` | FAIL (124.2 s, 1 call, `COMPILE_ERROR`) | PASS (74.9 s, 3 calls, 2 tools) | Harness fixed compile/width via tool loop. |
| `product-truncation` | FAIL (38.9 s, 1 call) | PASS (102.0 s, 3 calls, 2 tools) | Harness fixed truncation via tool loop. |
| `symmetric-clipping` | FAIL (32.9 s, 1 call) | FAIL (300.3 s, 9 calls, 7 tools) | Timed out at 300s; failed `symmetric` (`tb.sv:4`). |
| `unity-width` | FAIL (32.9 s, 1 call, `COMPILE_ERROR`) | FAIL (300.2 s, 8 calls, 6 tools, `COMPILE_ERROR`) | Timed out at 300s. |
| `xor-seed-load` | FAIL (70.1 s, 1 call, `COMPILE_ERROR`) | PASS (95.8 s, 3 calls, 2 tools) | Harness fixed compile/seed load via tool loop. |

**Summary (`pyrpl`):** Raw 1/8 PASS; Harness 3/8 PASS (`pfd-width`, `product-truncation`, `xor-seed-load` gained over raw; `clip-direction` regressed).

## Fixes landed during this baseline round
- `a6c08dd`: `hasUnsavedCode` in `src/agent.ts` now ignores non-code fenced blocks (e.g. ` ```text ` simulation output) so reproduction steps do not loop on a missing `write_file` tool.
- `3aaae1f`: `runProjectTask` in `examples/eval/src/project-tasks.ts` now calls `chmod(0o644)` after `copyFile` so read-only vendor sources (such as `vendor/pyrpl`) are writable on Windows.
