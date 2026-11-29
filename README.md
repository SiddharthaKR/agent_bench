# Agent Bench

Agent Bench is a light harness that lets local language models do hardware coding for FPGA, DPU and GPU projects. It runs agents and workflows through an OpenAI-compatible model server and records their tool calls. A browser app provides Work, Workflows, Trace, Agents and an optional Results screen for the owner's Lab tests.

Newcomers: [First-use guide](docs/GUIDE.md) · [Create a workflow](docs/WORKFLOW-GUIDE.md) · [Architecture](docs/ARCHITECTURE.md) · [Glossary](docs/GLOSSARY.md) · [How-tos](docs/HOWTO.md) · [Examples](examples/)

## Status

Work in progress, developed on one Windows PC and meant to run on Linux. Current state, measured results and next steps are in [HANDOFF.md](HANDOFF.md); what was built and the plan ahead are in [docs/plan-big-models.md](docs/plan-big-models.md); the older history is in [PLAN.md](PLAN.md).

What it offers today: a VS Code style Work screen (files, editor, real terminal, agent chat with the open file and selection as context), agents (a plain **General** assistant by default, and FPGA, testbench and verifier agents), workflows with a beginner **Workflow tutorial**, traces, calculators, a Settings menu, and a desktop app. Coming next: project notes and "Continue from" a session, web and office-knowledge research agents (off by default), Markdown answers and previews, and a shared tool and MCP library.

Measured on 2026-11-15 with a small local model (Gemma 4 E4B on Ollama, thinking off), VerilogEval specification-to-RTL, one run each:

| Set | Raw model, one request | This harness |
|---|---|---|
| Held-out, 117 problems (nothing tuned on them) | 49 passed (42%) | 64 passed (55%) |
| Dev, 39 problems (tuned on) | 15 passed (38%) | 27 passed (69%) |

The harness takes about 18 s per problem against about 4 s raw. Larger models have not been measured yet. No licence has been chosen for this repository yet.

Folder layout:

- `src/`: engine, command-line tools, local HTTP server and shared types.
- `web/`: React browser app.
- `agents/`, `workflows/`: agent definitions, agent skills and workflow files.
- `examples/eval/`: task prompts, evals and scoring scripts.
- `runs/`: traces and scored results in `results.jsonl`.
- `test/`, `docs/`: tests and documentation.

Quick start on one machine: use Node 22.19 or newer, iverilog with vvp, and a running OpenAI-compatible model server. Run these commands from the repository root:

```bash
npm install
```
```bash
npm run web:install
```
```bash
npm run web:build
```

Set the server URL, exact model ID and compile/simulate command paths in `config.local.json`; it overrides `config.json`. See the small example in [server instructions](docs/server.md).

```bash
npm run app -- --folder <absolute-project-path>
```

Open http://localhost:4600. This is development mode, started by hand, with no service installed.

The beginner guides (the first-use tour with its **Guide** button, and the **Workflow tutorial** on the Workflows screen) are on by default. To turn them off for a setup, set `AGENT_BENCH_GUIDES=off` before starting the app (also in the desktop app), for example `AGENT_BENCH_GUIDES=off npm run app` (PowerShell: `$env:AGENT_BENCH_GUIDES="off"; npm run app`).

Agents live in `agents/<name>/agent.json` and `prompt.md`. Skills are Markdown files in `agents/<name>/skills/`. Workflows are JSON files in `workflows/`; they can also be edited in the browser. Turn off Lab tools to hide the owner's Results tab.

Read [PLAN.md](PLAN.md) for the design and progress, [docs/server.md](docs/server.md) for the office server and scoring commands, and [examples/](examples/) for code usage.

## Terminal chat: `bench`

`bench` is a chat with an agent in a terminal (`/help` lists `/new /agent /server /plan /act /compact /stop /sessions /continue /exit`; Esc stops a turn). In the app's Terminal tab, type `bench`: it uses the running app, and its sessions show in the app's session list afterwards. Over ssh or in any other shell, run it from the checkout with `npm run bench -- --folder <project>` (or `node bin/bench.mjs`, or put `bin/` on your PATH yourself); it then starts the same server on a free local port and saves sessions under the checkout's `runs/` (`--data <dir>` picks another data folder). Edits ask `[y]es / [n]o / [d]iff` unless you pass `--no-ask`. Needs Node 22+ and `npm install`; nothing is sent to a model until you type a message.

## Scoring tasks

The tuning set contains `gain`, `counter`, and `fir4`. The held-out set contains `pwm`, `seqdet`, `regbank`, `fifo`, `accum`, and `uart_tx`. Tune skills and hints only on the tuning set; the held-out set is only measured. Run either set with `bash examples/eval/scripts/eval_set.sh <tuning|heldout>`, followed by the usual `eval_local.sh` options.

## External VerilogEval

Run specification-to-RTL VerilogEval v2 with `bash examples/eval/scripts/verilog_eval.sh dev -n 2 -s local-fast -t 90`. The external benchmark must be cloned first. See [setup, split policy, judging and failure reports](examples/eval/evals-external/README.md). Tune only on dev; measure heldout without reading its failures to adjust skills.
Run the bare model with `bash examples/eval/scripts/verilog_eval_raw.sh dev -s local-fast`; see [the repeatable PC and office server procedure](docs/verilog-eval.md).
Compare saved runs with `node examples/eval/scripts/verilog_eval_report.mjs --compare <harness folder> <raw folder>`.
## Restore a deleted example or workflow

See the [restore commands](examples/README.md#restore-a-deleted-example-or-workflow) to recover a sample and add it back to Workflows.

## RTL quality gate

Run `npm run quality -- design.v` for a model-free RTL check. Findings include line numbers; notes do not fail the gate. The final line is `QUALITY PASS` or `QUALITY FAIL`, with exit code 1 for failures. Optional `commands.lint` (Verilator) and `commands.synth` (Yosys) arrays in config enable external checks when installed; the configured Icarus compiler also runs with `-Wall`. The tools line lists checks that ran. Eval runs record `quality` and `qualityFindings` separately from the functional verdict; `bash examples/eval/scripts/check_evals.sh` checks every reference.

