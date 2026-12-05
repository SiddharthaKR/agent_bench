# Evaluation example (VerilogEval, RTLLM, CVDP, project tasks, reports, perf)

All evaluation scripts, tasks, datasets, workflows, and the Evals screen live in `examples/eval/`. Deleting this folder never breaks the core app.

## Run evaluations in the app

The Evals screen needs this add-on on the server side: run the app from the checkout (`npm run app` or `npm run desktop`), or build the desktop test build with `bash scripts/linux/build-desktop.sh --with-evals`. The normal installed app leaves the add-on out, and its Evals tab answers **Unknown route.** The test build loads `plugin.bundle.mjs` (made by `desktop/build-server.mjs --evals`) because a packaged app cannot import `plugin.ts`.

Enable **Lab tools** and open **Evals**. The default **Model and hardware** page evaluates one selected model at a time, with warm-up, first-token latency, decode throughput, 1k-token prefill, and concurrency 1 and 2. It uses one repeat and a configurable per-request timeout, and saves CSV, JSON, Markdown and HTML scorecards in a unique job folder. Endpoint or streaming errors remain unavailable metrics, rather than successful scores. This measures the endpoint and its serving stack together; it does not invent GPU utilization or coding-quality scores.

Use the on-screen **Prompt template for a fair model run** unchanged before the benchmark specification. Run **Model quality** for the same selected model to record correct and wrong judged answers. Keeping serving and correctness as separate measurements prevents a fast endpoint from being mistaken for a capable coding model.

The same default workflow, **Evaluate model and hardware performance**, appears in Workflows. Set its `servers` variable to configured IDs separated by spaces or commas. Its script and local configuration paths are resolved by the plugin, so commands work from another project folder.

For correctness, choose **Model quality**, **RTLLM**, **CVDP**, or **Project tasks**. The page checks prerequisites and shows setup issues before allowing a run. Choose the quality run's model in the app header.

LM Studio profiles discover their currently loaded models from `/v1/models`. One endpoint such as `172.20.1.187:1234` may therefore serve many selectable models without a separate saved profile for each one. After loading or unloading a model, use **Settings → Scan LM Studio models**; scanning is manual and does not poll the server in the background. The exact selected model is pinned for the complete evaluation and written to its results.

Model quality uses VerilogEval with a stable five-task Quick check, All tasks, or manually chosen tasks. Click a problem in the run list to see its steps; under them, the folded **Files** section shows what each judge scored (the RTL, the compile and simulation logs) and the raw model's full reply. **Open in Workflows** beside the workflow selector shows that workflow's graph, with a "What this workflow uses" list of each step's agent, skills, MCP servers, tools and helpers. Each run also saves that setup, as it was when the run started, to `setup.json` in its folder, so later changes to an agent do not blur which setup gave which score. To keep a run as a dated record, `node examples/eval/scripts/app_run_summary.mjs <run folder> --out docs/rounds/<date>-<name>.md` writes its setup, pass rates (all, dev, held-out), verdict counts, the problems only one side passed, and one row per problem. Its workflow selector includes scoring workflows and defaults to harness against raw. The app does not show research split controls. RTLLM uses a benchmark checkout with Icarus Verilog on PATH. CVDP needs its checkout, Python dependencies, a working Docker engine, and Bash (Git Bash on Windows); use a no-commercial-tool dataset. Project tasks need a PyRPL or private target RFSoC source checkout and the task's simulator or Vivado. Sources are copied into a fresh evaluation workspace.

RTLLM, CVDP, and project tasks default to a one-task limit. RTLLM supports raw and harness modes; project tasks also support cheap mode. CVDP runs one limited batch using its runner timeout, without custom repeats or seconds controls. Nothing downloads or starts automatically. The research split CLI commands below remain compatible with historical evaluation scripts.

Managed RTLLM, CVDP, and project runs show live output, a Stop button, and run history. Each job keeps its artifacts under the app data directory's `runs/eval-jobs/<id>/artifact/`. Jobs active when the app exits are stopped; unfinished records found after a restart are marked interrupted. The **Results** tab retains the existing saved-result browser alongside managed run history. The CLI commands below remain available.

Run every command from the repository root in a bash shell.

VerilogEval has 156 problems, split into two parts with no overlap:

| Set | Problems | Meaning |
|---|---|---|
| `dev` | 39 | Used to improve the harness |
| `heldout` | 117 | Never studied; the honest score |
| `all` | 156 | Both together |

**Raw** means the model answers once with no harness. **Harness** means the model works with tools and checks. **Both** runs raw, then the harness, and prints a side-by-side comparison.

## Choosing the model server

| Server | Intended endpoint/model | Configured maximum seconds per problem |
|---|---|---:|
| `office` | Loaded LM Studio model on 172.20.1.126 | 1800 |
| `mac-gptoss` | Selected LM Studio model on 172.20.1.187 | 3600 |
| `mac-qwen` | Selected LM Studio model on 172.20.1.187 | 3600 |

Set the profile in the scoring shell, for example with `export SERVER=mac-gptoss`. For setup, supply the LM Studio OpenAI-compatible URL and the exact loaded model ID. Replace both placeholders below.

```bash
BASE_URL="http://SET-MAC-STUDIO-ADDRESS:1234/v1" MODEL_ID="SET-THE-LM-STUDIO-MODEL-ID" bash examples/eval/scripts/server_setup.sh
```

Setup writes `baseUrl` and `model` under `servers[SERVER]` in `config.local.json`. Repeat for the other profile, then select either with `SERVER=mac-qwen bash examples/eval/scripts/server_run.sh dev both` or the corresponding profile name. The lower-level scoring scripts accept `-s mac-qwen`.

## 1. Once per server: setup

```bash
git pull origin master
```
Open `examples/eval/scripts/server_setup.sh` and set `MODEL_ID` to the exact model name LM Studio shows. Then run:
```bash
bash examples/eval/scripts/server_setup.sh
```

## 2. Quick test first (3 problems, about 5 minutes)

```bash
bash examples/eval/scripts/server_run.sh dev both -r 1 -n 3
```
If this prints a comparison with PASS lines, everything works.

## 3. Ready commands for each case

| Case | Command |
|---|---|
| Dev, raw and harness | `bash examples/eval/scripts/server_run.sh dev both` |
| Held-out, raw and harness | `bash examples/eval/scripts/server_run.sh heldout both` |
| Everything (156), raw and harness | `bash examples/eval/scripts/server_run.sh all both` |
| Dev, raw only | `bash examples/eval/scripts/server_run.sh dev raw` |
| Dev, harness only | `bash examples/eval/scripts/server_run.sh dev harness` |
| Held-out, raw only | `bash examples/eval/scripts/server_run.sh heldout raw` |
| Held-out, harness only | `bash examples/eval/scripts/server_run.sh heldout harness` |
| Held-out, one run instead of three (faster) | `bash examples/eval/scripts/server_run.sh heldout both -r 1` |
| Harness with more time per problem | `bash examples/eval/scripts/server_run.sh dev harness -t 300` |
| Harness with the fpga-fast workflow | `bash examples/eval/scripts/server_run.sh dev harness -w workflows/fpga-fast.json` |

Full results for the deck (dev and held-out separately, one after the other):
```bash
bash examples/eval/scripts/server_run.sh dev both && bash examples/eval/scripts/server_run.sh heldout both
```

## 4. Options

| Option | Default | Meaning |
|---|---|---|
| first word | `heldout` | `dev`, `heldout` or `all` |
| second word | `both` | `raw`, `harness` or `both` |
| `-r N` | 3 | Runs per problem. One run can swing by about 3 problems, so use 3 for dev |
| `-t S` | Server seconds, then 120 | Seconds per problem. Raise it (e.g. 300) if many results say `TIME` |
| `-n N` | all | Only the first N problems, for a quick test |
| `-w FILE` | none | Harness only: run a workflow file instead of the plain agent |

## 5. Rough time on the server

Depends on the model. As a guide from the 12B on a laptop: raw about 20 s per problem, harness about 60 to 80 s.

| Command | Problem runs |
|---|---|
| `dev both` (3 repeats) | 39 x 3 raw + 39 x 3 harness |
| `heldout both` (3 repeats) | 117 x 3 raw + 117 x 3 harness |
| `heldout both -r 1` | 117 raw + 117 harness |

Use `tmux` or `nohup` for long runs so they survive a closed connection:
```bash
nohup bash examples/eval/scripts/server_run.sh heldout both > runs/heldout.log 2>&1 &
tail -f runs/heldout.log
```

## 6. Where the results are

| File | Contents |
|---|---|
| `runs/compare-dev-<time>.txt` | Dev: one row per problem, raw against harness, totals at the end |
| `runs/compare-heldout-<time>.txt` | Held-out: the same |
| `runs/verilog-eval/<time>/` and `runs/verilog-eval-raw/<time>/` | Every problem's files and trace |
| `runs/results.jsonl` | One line per problem run |

## 7. Numbers for the deck (slide 8)

After the raw and the harness runs have finished:
```bash
node examples/eval/scripts/deck_numbers.mjs
```
It takes the newest raw and newest harness run and prints one line per slide 8 row: held-out and dev, raw and harness, with passed, compile errors, time-outs median and 95th-percentile seconds, and mean tool calls per problem when recorded. Type those numbers into the blank column of slide 8.

For older runs, give the folders: `node examples/eval/scripts/deck_numbers.mjs <harness folder> <raw folder>`.

Full dataset, raw and harness run separately, then the numbers:
```bash
bash examples/eval/scripts/server_run.sh all raw
bash examples/eval/scripts/server_run.sh all harness
node examples/eval/scripts/deck_numbers.mjs
```

## Phase 5: cheap-first and project tasks

Run VerilogEval in cheap-first mode (one raw answer, one check, and the repair agent only on failure):
```bash
SERVER=mac-gptoss bash examples/eval/scripts/server_run.sh dev cheap
SERVER=mac-gptoss bash examples/eval/scripts/server_run.sh heldout cheap
node examples/eval/scripts/deck_numbers.mjs
```
Keep cheap-first as a default only if it beats raw and the plain harness on dev and held-out for that model.

Run the project task set (PyRPL and the private target RFSoC flow):
```bash
node examples/eval/scripts/project_tasks.ts --source pyrpl=/path/to/pyrpl/fpga --source <private-project-id>=/path/to/private-rfsoc/base --server mac-gptoss --mode cheap
node examples/eval/scripts/project_tasks.ts --source pyrpl=/path/to/pyrpl/fpga --source <private-project-id>=/path/to/private-rfsoc/base --server mac-qwen --mode cheap
node examples/eval/scripts/project_tasks.ts --source pyrpl=/path/to/pyrpl/fpga --source <private-project-id>=/path/to/private-rfsoc/base --server office --mode cheap
node examples/eval/scripts/deck_numbers.mjs --project
```

For a reproducible same-model SystemVerilog comparison, run one project task in all three modes with the same server and time budget:

```powershell
npx tsx examples/eval/scripts/project_tasks.ts --server local-fast --mode raw --task rtl-debug/always-zero --seconds 300 --output runs/fpga-baseline/rtl-debug-e4b-raw
npx tsx examples/eval/scripts/project_tasks.ts --server local-fast --mode harness --task rtl-debug/always-zero --seconds 300 --output runs/fpga-baseline/rtl-debug-e4b-harness
npx tsx examples/eval/scripts/project_tasks.ts --server local-fast --mode opencode --opencodeModel ollama/gemma4-e4b-ctx32768:latest --task rtl-debug/always-zero --seconds 300 --output runs/fpga-baseline/rtl-debug-e4b-opencode
```

Each mode receives a fresh isolated workspace containing only the task's listed source files. The held-out check remains private until the model or workflow has finished. `raw` is scored by that private judge. The FPGA `harness` mode passes only when the reproduce/fix workflow reaches `done` and the private judge passes. `opencode` passes only when OpenCode exits successfully and the same private judge passes.

The `timing` project (fixtures and tasks bundled, no `--source` needed) holds five held-out Vivado timing repairs on the licence-free `xcku3p-ffva676-1-e` part: logic depth, fanout, DSP/BRAM inference, pipelining and a clock constraint. Each check runs the Icarus testbench first and only then Vivado synthesis and implementation out of context; it passes only when function passes, WNS and WHS are not negative, the declared latency range and resource budget hold and the target clock is active. A check takes several minutes. Set `VIVADO_BIN` if `vivado` is not on PATH, and run `RUN_SLOW_TESTS=1 npx vitest run examples/eval/test/timing-references.test.ts` to prove every start design fails and every reference repair passes.

Inspect each task folder for the audit evidence:

- `result.json` records the mode, model, verdict, timing, usage fields and verification summary;
- `workflow-state.json` records every harness step and its `PASS`, `FAIL` or `NOT RUN` evidence;
- `opencode-output.txt` records OpenCode's raw output, including configuration or launch failures.

## 8. Common problems

| Message | Fix |
|---|---|
| `Run examples/eval/scripts/server_setup.sh first.` | Do step 1 |
| Many `TIME` verdicts | Add `-t 300` |
| `NO_FILE` | The model never wrote the design file; normal for some problems |
| Connection refused | Start LM Studio's server and load the model |

## More benchmarks: RTLLM and CVDP

### RTLLM 2.0

RTLLM 2.0 has 50 RTL design tasks under `external/rtllm/` (5 are excluded in `examples/eval/scripts/bench/rtllm-known-bad.json` due to Icarus Verilog or upstream testbench issues, leaving 45 active tasks). If the benchmark clones live outside the repo, pass `--root <path>` or set `BENCH_ROOT` / `RTLLM_ROOT`.

```bash
# List tasks
node examples/eval/scripts/bench/rtllm.ts --list

# Run RTLLM raw or harness per model
node examples/eval/scripts/bench/rtllm.ts --server mac-gptoss --mode raw
node examples/eval/scripts/bench/rtllm.ts --server mac-gptoss --mode harness

node examples/eval/scripts/bench/rtllm.ts --server mac-qwen --mode raw
node examples/eval/scripts/bench/rtllm.ts --server mac-qwen --mode harness

node examples/eval/scripts/bench/rtllm.ts --server office --mode raw
node examples/eval/scripts/bench/rtllm.ts --server office --mode harness

# Quick 3-task check
node examples/eval/scripts/bench/rtllm.ts --server mac-qwen --mode raw --limit 3

# Side-by-side report (newest raw vs newest harness per server)
node examples/eval/scripts/bench/report.mjs --suite rtllm
```

### CVDP (NVIDIA)

**Machine requirements:**
- **Python 3** (3.12 recommended) with CVDP's dependencies installed in a virtual environment (`python3 -m venv cvdp_env && source cvdp_env/bin/activate && pip install -r external/cvdp/requirements.txt`).
- **Docker CE** with the open-source simulation image built once from `external/cvdp/`:
  ```bash
  docker build -f docker/Dockerfile.sim -t nvidia/cvdp-sim:v1.0.0 .
  ```
- **Dataset:** The bundled `example_dataset/` works out of the box. For the full benchmark, download `nvidia/cvdp-benchmark-dataset` from HuggingFace (public, not gated — no login required) and pass `--dataset <path.jsonl>`. Commercial subsets (`*_commercial.jsonl` without `_no_commercial`) require commercial EDA simulators and are skipped automatically.
- **Network reachability:** LM Studio (`mac-gptoss` / `mac-qwen` / `office` in `config.json`) must be reachable from the Docker host (and from inside containers in agentic mode; use the LAN IP or `host.docker.internal`, not `127.0.0.1`).

```bash
# Non-agentic (raw) CVDP on the default no-commercial code-generation subset
bash examples/eval/scripts/bench/cvdp.sh --server mac-gptoss
bash examples/eval/scripts/bench/cvdp.sh --server mac-qwen
bash examples/eval/scripts/bench/cvdp.sh --server office

# Single problem or custom dataset
bash examples/eval/scripts/bench/cvdp.sh --server mac-qwen --dataset /path/to/cvdp_nonagentic.jsonl --id <problem_id>
```

For **harness (agentic)** CVDP, build the Agent Bench CVDP container image once with `bash examples/eval/scripts/bench/cvdp_agent/build.sh`, then use `--mode harness` (it uses the agentic no-commercial set by default).

Each server and mode writes to its own folder, `runs/bench/cvdp/work_<server>-<mode>/`. NVIDIA's report for a run: `python external/cvdp/run_reporter.py runs/bench/cvdp/work_<server>-<mode>/report.json`.

### One benchmark, one model, one mode at a time

Every benchmark runs on its own, with one model and one mode per command, so you choose exactly what to run. Results never mix: each command records its own run.

| Benchmark | Raw | Harness | Report |
|---|---|---|---|
| VerilogEval | `SERVER=mac-gptoss bash examples/eval/scripts/server_run.sh all raw` | `SERVER=mac-gptoss bash examples/eval/scripts/server_run.sh all harness` | `node examples/eval/scripts/deck_numbers.mjs` |
| RTLLM | `node examples/eval/scripts/bench/rtllm.ts --server mac-gptoss --mode raw` | `node examples/eval/scripts/bench/rtllm.ts --server mac-gptoss --mode harness` | `node examples/eval/scripts/bench/report.mjs --suite rtllm` |
| CVDP | `bash examples/eval/scripts/bench/cvdp.sh --server mac-gptoss --mode raw` | `bash examples/eval/scripts/bench/cvdp.sh --server mac-gptoss --mode harness` | `python external/cvdp/run_reporter.py runs/bench/cvdp/work_mac-gptoss-<mode>/report.json` |

For Qwen, replace `mac-gptoss` with `mac-qwen`. For Gemma on the A100 server, use `office`. VerilogEval also has `cheap` mode (Phase 5).

**Rough time on the Mac Studio:**
- **RTLLM (45 tasks):** ~15–25 minutes raw, ~45–90 minutes harness.
- **CVDP example subset:** ~5–15 minutes raw; full HuggingFace dataset takes several hours depending on model speed and Docker container overhead.
- **VerilogEval held-out (117 problems, 3 repeats):** ~2–3 hours raw, ~6–10 hours harness.

## Evaluation report

Generate a single self-contained HTML report (`runs/reports/<time>/report.html`) and per-task CSV (`runs/reports/<time>/tasks.csv`) across VerilogEval, RTLLM, project tasks, and CVDP:

```bash
# Newest run of each suite, server, and mode
node examples/eval/scripts/report/eval_report.mjs

# Omit held-out failure details (for sharing or inspection)
node examples/eval/scripts/report/eval_report.mjs --no-heldout-details

# Per-model reports
node examples/eval/scripts/report/eval_report.mjs --server mac-gptoss
node examples/eval/scripts/report/eval_report.mjs --server mac-qwen
node examples/eval/scripts/report/eval_report.mjs --server office

# Filter by suite, mode, date, or explicit run folder
node examples/eval/scripts/report/eval_report.mjs --suite verilog-eval --mode raw --mode harness --since 2026-11-01
node examples/eval/scripts/report/eval_report.mjs --run runs/verilog-eval/<time>
```

## Hardware performance (Mac vs A100)

This benchmark measures raw hardware and model-serving speed (TTFT, decode tok/s, prefill tok/s across context sizes, and concurrency scaling). It is **separate from the coding harness** and does not run any agents or Verilog benchmarks.

```bash
# Quick single-repeat check on local Ollama
node examples/eval/scripts/perf/llm_perf.mjs --server local-fast --quick

# Full 3-repeat comparison: Mac Studio vs A100 server
node examples/eval/scripts/perf/llm_perf.mjs --server mac-gptoss --server mac-qwen --server office

# With key-based SSH for GPU / hardware stats (optional, never stores passwords)
node examples/eval/scripts/perf/llm_perf.mjs --server mac-gptoss --server mac-qwen --server office --ssh mac=user@172.20.1.187 --ssh office=user@172.20.1.126
```

Results land in `runs/perf/<time>/` (`results.json`, `results.csv`, `report.md`, and `report.html`). You can also run `examples/eval/workflows/llm-perf.json` from the Workflows tab.
