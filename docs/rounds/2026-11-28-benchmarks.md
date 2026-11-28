# Round notes: RTLLM 2.0 and CVDP benchmarks (2026-11-28)

## What was built
- **RTLLM 2.0 runner & report:** `src/bench/rtllm.ts`, `scripts/bench/rtllm.ts`, `scripts/bench/report.mjs`, `scripts/bench/rtllm-known-bad.json`.
- **CVDP runner & factory:** `scripts/bench/cvdp_factory.py`, `scripts/bench/test_cvdp_factory.py`, `scripts/bench/server_env.mjs`, `scripts/bench/cvdp.sh`, and Docker agentic entry `scripts/bench/cvdp_agent/{Dockerfile,run.mjs,build.sh}`.
- **Unified runner & docs:** `scripts/bench/run_all.sh` and `docs/usage.md` ("More benchmarks: RTLLM and CVDP").

## Choices I made
- **RTLLM `verified_*.v` module rename in reference check:** Many RTLLM `verified_<name>.v` files name their module `verified_<name>` (or `verified_multi_pipe` / `verified_adder_64bit`) while `testbench.v` instantiates `<task>`. The reference-verification test normalizes `module verified_<...>` to `module <task>`, matching how `verilog_eval_report.mjs` renames `RefModule` to `TopModule`.
- **RTLLM `$readmemh` data files copied only during judging:** Tasks `calendar`, `alu`, and `signal_generator` read `.txt`/`.dat` reference tables in `testbench.v`. `judgeRtllmTask` copies `.dat/.hex/.mem/.txt` (excluding `design_description.txt`) into `judgeDir` after the model finishes so the model never sees them while working.
- **RTLLM known-bad list (`scripts/bench/rtllm-known-bad.json`):** Excluded 5 of 50 tasks where the upstream reference or testbench fails under Icarus Verilog (`asyn_fifo`, `ring_counter`, `freq_divbyeven`, `radix2_div`, `clkgenerator`). All other 45 references pass.
- **RTLLM results TSV location:** Appends rows to `runs/results.tsv` (overridable via `--results`) with columns `when`, `run`, `suite`, `task`, `server`, `model`, `mode`, `verdict`, `pass`, `seconds`, `model_calls`, `tokens`.
- **CVDP factory configuration via env vars:** `scripts/bench/server_env.mjs` reads `config.json` + `config.local.json` and exports `CVDP_SERVER_*` variables consumed by `cvdp_factory.py` (no JSON parsing in bash, and `cvdp_factory.py` has zero third-party imports so `python -I -m unittest` runs cleanly without CVDP's venv).
- **CVDP agentic entry (`scripts/bench/cvdp_agent/`):** Implemented as a thin Node wrapper (`run.mjs`) inside a Dockerfile extending `nvidia/cvdp-sim:v1.0.0` with Node 24 + Agent Bench (`src/` + `agents/fpga/`).
