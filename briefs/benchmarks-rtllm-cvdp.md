# Two more benchmarks: RTLLM 2.0 and CVDP, runnable with the owner's Mac models

You work alone; nobody can answer questions. Read `briefs/common.md` (follow its "Test first (TDD)" section), `scripts/server_run.sh`, `scripts/verilog_eval_raw.mjs`, `scripts/verilog_eval_report.mjs`, `src/eval-run.ts`, `config.json` (the server entries) and `docs/usage.md`. When a choice is not settled here, take the smaller option and list it under "Choices I made" in `docs/rounds/2026-11-28-benchmarks.md` (write it as you go). Do not commit. Do not touch `config.local.json` or `workflows/workflow-1.json`.

**The benchmarks are already cloned (git-ignored):**
- `external/rtllm` (https://github.com/hkust-zhiyao/RTLLM): about 50 tasks under `Arithmetic/`, `Control/`, `Memory/` and `Miscellaneous/`. Each task folder has `design_description.txt` (the spec), `testbench.v` and `verified_<name>.v` (the reference).
- `external/cvdp` (https://github.com/NVlabs/cvdp_benchmark): NVIDIA's runner (`run_benchmark.py`, Docker + cocotb harness) and `example_dataset/*.jsonl`. Read its `README.md`, `README_NON_AGENTIC.md`, `README_AGENTIC.md` and `LOCAL_INFERENCE_GUIDE.md`.

**Rules:**
- **No new npm dependencies.**
- **Never show a model the reference solution, the testbench, the harness or the `*_with_solutions` files.** The agent sees only the spec (and, for CVDP, what the dataset says is given in context).
- **Never read or print model traces of held-out VerilogEval problems.**
- **Two other builders are working at the same time:** one on saved runs in `src/server/http.ts`, `src/workflow.ts` and the Workflows screen, one on Phase 5 (`scripts/project_tasks.ts`, `src/project-tasks.ts`, `tasks/`, `workflows/cheap-first*.json`, `scripts/deck_numbers.mjs`, `src/eval-run.ts`, `scripts/verilog_eval_*`). Do not edit those files. Put your code in new files under `scripts/bench/` and `src/bench/`, plus a new section in `docs/usage.md`.

## 1. RTLLM 2.0 runner (raw and harness)

- `scripts/bench/rtllm.ts --server <name> --mode raw|harness [--task <name>] [--repeats n] [--list]`. For each task:
  1. Make a fresh `runs/bench/rtllm/<run>/<task>/` folder holding only the spec (as `task.md`).
  2. **raw:** one model call that writes the module. **harness:** the fpga agent in a session-like run (the same engine pieces the VerilogEval harness uses), with the task's own module name and ports from the spec, and its usual compile/sim tools. The hidden testbench is never in the folder while the model works.
  3. Copy in `testbench.v`, compile with Icarus (`-g2012`, the same simulator command config the app uses), run it, and decide pass/fail from the testbench's output. Read RTLLM's testbenches to learn their pass message, for example "Your Design Passed".
  4. Append a row to `results.tsv` with `suite: rtllm`, the task, server, model, mode, pass, seconds, model calls and tokens.
- A report script `scripts/bench/report.mjs --suite rtllm` prints pass counts per mode and server from the newest runs (raw vs harness side by side), in the style of `deck_numbers.mjs`. Do not edit `deck_numbers.mjs`.
- Tests first:
  - task discovery finds every task folder (it lists its count) and skips folders missing a testbench or spec
  - the run folder never contains the testbench or `verified_*` file during the model step (a fake model checks)
  - pass/fail parsing on recorded testbench outputs
  - every `verified_*.v` reference passes its own testbench with Icarus, so the harness is right (skip with a message if `iverilog` is missing). List any that fail and exclude them, with the reason, in a `scripts/bench/rtllm-known-bad.json`.
  - the report from a fixture results file

## 2. CVDP (NVIDIA) with the owner's models

- **Raw (non-agentic):** use NVIDIA's own `run_benchmark.py`. Write `scripts/bench/cvdp_factory.py`, a custom model factory as described in their guides, that calls an **OpenAI-compatible** endpoint taken from Agent Bench's `config.json` server entry (LM Studio on the Mac, Ollama locally): base URL, model, max tokens and timeout.
  - `scripts/bench/cvdp.sh --server <name> [--dataset <jsonl>] [--id <problem>]` reads the server entry, using a small Node helper so there is no JSON parsing in bash, sets the environment the factory reads, and runs `python run_benchmark.py -f <dataset> -l -m <model> -c scripts/bench/cvdp_factory.py`.
  - Default to the **no-commercial** code-generation subset, which needs only open tools (Icarus, cocotb in Docker). The commercial subsets need commercial simulators, so say so and skip them.
- **Harness (agentic):** CVDP's agentic mode runs an agent inside a Docker image they define. Read `README_AGENTIC.md` and choose the smallest working way to put Agent Bench's fpga agent behind it.
  - Preferred: a thin agent entry point (`scripts/bench/cvdp_agent/`) that their agentic runner can call. It reads the problem from the files they mount, runs Agent Bench's agent loop against the configured OpenAI-compatible server, and writes the answer where their harness expects it.
  - If that needs Docker image changes, write the Dockerfile and say exactly what to build.
  - If it truly cannot be done without their full agent image, say why under "Choices I made" and leave raw mode working.
- **Requirements:** in `docs/usage.md`, under a new "More benchmarks: RTLLM and CVDP" section, list everything CVDP needs on the machine that runs it:
  - Python 3 and their `requirements.txt` (in a venv)
  - Docker
  - the full dataset from HuggingFace, `nvidia/cvdp-benchmark-dataset`. Say whether it is gated (needs a login); the example dataset works without it.
  - a note that the Mac's LM Studio must be reachable from the Docker host
- Tests first, no Docker needed:
  - the factory's request building from a config entry (base URL, model, max tokens), using Python's unittest when run by a Node test through `python -I`, skipped if Python is missing
  - `cvdp.sh` argument handling
  - the solution files are never passed to the model: the factory refuses a prompt that contains a known solution marker, and a unit test proves it

## 3. One place to run them

- `scripts/server_run.sh` must not change (another builder owns the eval files). Instead, add `scripts/bench/run_all.sh <server> <raw|harness>`, which runs VerilogEval (by calling the existing `server_run.sh`), RTLLM and CVDP raw in turn, then prints all three reports.
- In `docs/usage.md`, give the exact commands for the owner's Mac models. The server names are in `config.json`; look for the Mac entries such as `mac-gptoss` and `mac-qwen`, and if they are missing, say how to add them. Also give the time it will roughly take.

## Checks

- `npm.cmd install` first (this is a fresh worktree; the `external/` clones are in the main folder `../Harness/external`, so point the scripts at a `--root` or an environment variable, and default to `./external`).
- `npx.cmd tsc --noEmit` (root and `web/`).
- `npx.cmd vitest run` with `C:/iverilog/bin` on PATH. The process-tree kill test can flake under load; say if anything else fails.
- **One real RTLLM run on this PC:** raw and harness on 3 tasks with the server `local-fast` (Gemma E4B through Ollama at `localhost:11434`). The run must complete and record.
- If Python is present, run `cvdp_factory.py`'s unit test. Docker is likely absent; say what you could not run.
- Report the counts, each new test, and that you saw it fail first.
