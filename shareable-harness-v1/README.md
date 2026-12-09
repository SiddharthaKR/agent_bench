# Agent Bench Verilog harness

A terminal-only demonstration of the draft, compile, feedback and repair loop from Agent Bench. The same simulator and independent testbench score both arms. The optional VerilogEval mode reads your own checkout of the benchmark.

## Run it in two minutes

Install Node.js 22.19 or later and Icarus Verilog (`iverilog` and `vvp` on PATH). On Windows you can set the environment variables `IVERILOG` and `VVP` to the full executable paths instead. Unzip the folder, open a terminal in it and run:

```sh
node bench.mjs compare --replay
```

This runs real Icarus with two scripted sets of RTL drafts. Expected results are raw **0/2** and harness **2/2**. The raw mux fails to compile and the raw flip-flop resets between clock edges. The retry fixes those specific errors. Exit code **1** is expected because the raw trials failed. Replay tests the mechanism and requires no model server. Its scores are scripted demonstration results.

## Pick a model from server .127 or .187

Set `HARNESS_SERVER_127` and/or `HARNESS_SERVER_187` to the approved OpenAI-compatible base URL for that server, including `/v1`. For example, in PowerShell:

```powershell
$env:HARNESS_SERVER_127 = 'http://<team-server-ending-in-127>:1234/v1'
$env:HARNESS_SERVER_187 = 'http://<team-server-ending-in-187>:1234/v1'
```

In Bash or Zsh, use `export HARNESS_SERVER_127='http://<team-server-ending-in-127>:1234/v1'` and the corresponding command for .187. If needed, set the matching `HARNESS_SERVER_127_API_KEY` or `HARNESS_SERVER_187_API_KEY` environment variable. The runner queries that server's `/models` and accepts its exact model IDs. When one model is listed, `--model` can be omitted.

```sh
node bench.mjs models --server 127
node bench.mjs models --server 187
node bench.mjs raw --server 127 --model "<model ID>"
node bench.mjs harness --server 127 --model "<model ID>"
node bench.mjs compare --server 187 --model "<model ID>" --repeat 3
```

**Raw** sends the specification once and submits the returned RTL. **Harness** starts with the same prompt, runs Icarus, and sends the latest draft and check failure back for revision. The demos also supply a small public behavioral check. Both modes submit to the same independent judge. Live requests use temperature 0 and a 4,096-token cap per reply. Harness permits up to three drafts by default within a 120-second draft window. Each Icarus invocation has a separate five-second limit. Compare alternates the arm order across tasks and repeats. The additional model calls and latency are part of the comparison.

## Run VerilogEval

Use a separate checkout of NVLabs VerilogEval at the revision used by Agent Bench:

```sh
git clone https://github.com/NVlabs/verilog-eval
git -C verilog-eval checkout c498220d0a52248f8e3fdffe279075215bde2da6
node bench.mjs compare --server 187 --model "<model ID>" --verilogeval verilog-eval --split dev --limit 3
```

Use `--split heldout` for an evaluation after tuning, or `--split all` for the full set. Remove `--limit` for the whole split. The model receives only each specification and, in harness mode, standalone compilation feedback. The scorer reads the test and reference separately. The standalone runner shares the spec-to-RTL format and judging approach with Agent Bench. It implements a smaller retry loop, with its own code extraction, RTL restrictions and budgets, so expect new measurements.

## Inspect the results

- `bench.mjs` handles model selection, repeats and paired scoring. `harness.mjs` contains the repair loop.
- `tasks/` contains the specs, public smoke tests, independent judges and replay drafts. To compare the RTL, open `first.sv` and `revised.sv` in either task.
- A run writes `runs/verilog-*/summary.json`, each arm's `trace.jsonl`, the actual drafts and Icarus logs. In the harness trace, look for `preflight`, `feedback` and `verdict`. Keep live run folders local when they contain private specifications or generated RTL.
- Exit **0** means all trials passed, **1** means at least one valid trial failed, and **2** means setup or infrastructure failed. The report lists infrastructure errors and excludes invalid pairs from the paired counts.

The runner accepts self-contained synthesizable RTL and invokes fixed tool commands. Run simulations in an environment appropriate for the generated code and benchmark inputs. The RTL checks are a narrow guard for the supported examples. A simulation pass measures the supplied cases. FPGA synthesis, timing and board behavior require their own checks.
