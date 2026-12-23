# Agent Bench

Agent Bench is a light, local-first harness for AMD/Xilinx FPGA engineering, prioritizing SystemVerilog, a private target RFSoC board and PyRPL-style mixed Python/RTL DSP projects. It helps local language models generate and debug RTL, run verification workflows, and work with Vivado and Vitis HLS through an OpenAI-compatible model server while recording their tool evidence. GPU, DPU, networking and other domain experiments remain in the repository, but FPGA is the current product and development focus. A browser app (also packaged as a desktop app) provides Work, Workflows, Trace, Agents, Calculators, Help and an optional Evals screen for the owner's Lab tests.

Newcomers: [FPGA roadmap](docs/FPGA-ROADMAP.md) · [First-use guide](docs/GUIDE.md) · [Create a workflow](docs/WORKFLOW-GUIDE.md) · [Architecture](docs/ARCHITECTURE.md) · [Glossary](docs/GLOSSARY.md) · [How-tos](docs/HOWTO.md) · [Examples](examples/)

## Two ways to run it

| | [Harness kit](shareable-harness-v1/) | Agent Bench (this whole repository) |
|---|---|---|
| For | Understanding and replicating the VerilogEval result | Daily FPGA work: app, agents, workflows, Vivado and Vitis tools |
| Size | About 650 lines in 7 files, Node.js and Icarus only, no install | About 32,000 lines of TypeScript, a web and desktop app |
| Start | `cd shareable-harness-v1` then `node bench.mjs replay` (10 seconds, no server) | `npm install`, then the quick start below |
| Raw vs harness | `node bench.mjs compare --server 187 --model <ID>` | `verilog_eval_raw.sh` and `verilog_eval.sh` (see [External VerilogEval](#external-verilogeval)) |
| Extend | Add a skill, hint or tool file ([guide](shareable-harness-v1/README.md#extend-the-harness-yourself)) | Agents screen, skill and tool library, workflows |

Setup, step by step: [shareable-harness-v1/SETUP.md](shareable-harness-v1/SETUP.md). To learn how a harness is built (tools, hints, skills, RAG), read the one-file Python version: [shareable-harness-v1/python/](shareable-harness-v1/python/README.md).

Start with the kit if you are new: it is the same loop (rules, compile every draft, hint, revise, hidden judge) without the app. The slides are in [`shareable-harness-v1/slides/`](shareable-harness-v1/slides/local-model-fpga-harness.pptx).

## Status

**REL2 local candidate — 0.2.0-preview.7.** Local master now contains the REL2 implementation; production source `1a9f0e51033122b48bd825f49cabd419d71c8491`. Existing-XPR/RTL project understanding, attempt-bound background Vivado jobs/signoff, checkpoint/Stop/restart ownership and execution-consistent traces are implemented and locally qualified. Integrated Linux: 2,867 passed / 47 skipped / zero failures; both typechecks and Linux package checks pass. Installed Vivado/Qwen/GPT-OSS/sandbox acceptance and the retained +37.18% RTL write slowdown remain open. Historical V1 failure and corrected V2 adjudication remain distinct. See the [authoritative execution queue](docs/HARNESS-IMPROVEMENT-PLAN.md#execution-queue) and [qualification](docs/REL2-QUALIFICATION-20261216.md). Finish REL2 before R3 or factory expansion; no external publication is implied.

**Development priority** — [Active implementation queue and acceptance criteria](docs/HARNESS-IMPROVEMENT-PLAN.md) · [Instructions for coding assistants](AGENTS.md). Fix shared tool use, feedback and measurement first. Then improve factory repairs and prove the gains on independent projects.

Work in progress, developed on one Windows PC and meant to run on Linux. The code is on GitHub (`master`). Current state and immediate handoff are in [HANDOFF.md](HANDOFF.md); the prioritized FPGA milestones are in [docs/FPGA-ROADMAP.md](docs/FPGA-ROADMAP.md); the earlier application plan is retained in [docs/plan-big-models.md](docs/plan-big-models.md), and older history is in [PLAN.md](PLAN.md).

What it offers today:

- **Work screen** in VS Code style: files, editor with tabs, a real terminal with splits, Problems and Output, a waveform view, and an agent chat that can send the open file and selection as context. Edits and commands wait for your approval in the chat (or run at once with the per-session YOLO switch). Checkpoints, Plan and Act modes, saved sessions, project notes and "Continue from" a session.
- **Agents**: a plain **General** assistant by default, plus FPGA, DPU, GPU, testbench, verifier, network measurement and two research agents (web and office knowledge, off by default). Skills, MCP servers and a shared tool and MCP library are edited on the Agents screen; global skills can be used by reference.
- **Workflows** with retries, per-step server and time limit, parallel groups, a dropdown with search, **Draft with AI**, a beginner **Workflow tutorial**, and example workflows (network packet capture, RTL waveform, private target RFSoC, PyRPL).
- **Tools**: FPGA calculators, CSV summary and plots with Save as PNG, Vivado IP lookup, Vivado log digest, register map generator, hosts and network measurement tools (`host_*`, `net_*`) with a safety check and a results card, and an error library of known errors and fixes.
- **Optional, off by default**: escalate to a bigger model after failed checks, speculative decoding on LM Studio, git option and Try on both, a private **cloud helper** (`ask_cloud`) with redaction, and [AMD Ross](docs/HOWTO.md#use-amd-ross-in-agent-bench) (Vivado guides, Vivado MCP connection, and offline document search).
- **Also**: traces for chats and workflows, an **Evals** screen (model and hardware performance, model quality) in the example plug-in, `bench` terminal chat, a Settings menu, an in-app **Help** reference, and the desktop app.

At the office the cloud models are **GitHub Copilot** (through the Copilot CLI) and the **Gemini API**. See [Cloud helper](docs/GUIDE.md#11-cloud-helper) and [HOWTO](docs/HOWTO.md#set-up-the-private-cloud-helper). Existing-RTL debugging remains a product goal. The active queue sets the implementation order. The Copilot MCP server (item 10b) and enterprise RAG connector are deferred.

Measured on 2026-11-15 with a small local model (Gemma 4 E4B on Ollama, thinking off), VerilogEval specification-to-RTL, one run each:

| Set | Raw model, one request | This harness |
|---|---|---|
| Held-out, 117 problems (nothing tuned on them) | 49 passed (42%) | 64 passed (55%) |
| Dev, 39 problems (tuned on) | 15 passed (38%) | 27 passed (69%) |

These are single runs. One run can move by about 3 problems, so the slides use averages of repeated runs: on dev, Gemma 4 E4B averages 18.5 raw vs 24 harness of 39, and Gemma 4 12B 21 vs 28.5. A larger model on the office server scored 118 vs 123 of all 156. The harness takes about 18 s per problem against about 4 s raw. No licence has been chosen for this repository yet.

Folder layout:

- `src/`: engine, agent loop, tools, command-line tools, local HTTP server and shared types.
- `desktop/`: Electron app. `scripts/linux/`: Linux setup and build scripts.
- `web/`: React browser app.
- `agents/`, `workflows/`: agent definitions, agent skills and workflow files.
- `examples/`: optional add-ons: `eval/` (benchmarks and the Evals screen), `network/`, the private target RFSoC example, `pyrpl/`, and `workflows/`.
- `library/errors/`: the error library entries.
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

**Browser** (any OS):
```bash
npm run app -- --folder <absolute-project-path>
```

Open http://localhost:4600. This is development mode, started by hand, with no service installed. `npm run app` rebuilds `web/dist` first when it is older than `web/src`.

**Windows desktop app** (own window; the server runs inside it; it also rebuilds `web/dist` when out of date):
```bash
npm run desktop
```
Its data lives in `%APPDATA%Agent Bench`.

Run the complete Windows verification suite with `npm run test:windows`. It prefers an installed native Git Bash over the WSL app alias, discovers a standard Icarus installation for the child processes, and reports missing optional tools before running Vitest. Extra Vitest arguments can follow `--`, for example `npm run test:windows -- test/session.test.ts`. Tests that start the real Vivado or Vitis are skipped unless `RUN_SLOW_TESTS=1` is set; they then run one file at a time. Run `git config core.hooksPath scripts/git-hooks` once per clone to run the typecheck and the test-run guard before each code commit.

**Linux** (office servers and desktops): the AppImage and `.deb` cannot be built on Windows. Run the scripts in `scripts/linux/` on the Linux machine:
```bash
bash scripts/linux/setup.sh
bash scripts/linux/build-desktop.sh
bash scripts/linux/install-desktop-entry.sh
```
`setup.sh --check` only reports what is missing. `build-desktop.sh --with-evals` makes a separate test build that also has the Evals tab (the normal build, for sharing, leaves it out). On a machine without a screen, use the browser version over an ssh tunnel. Steps: [docs/HOWTO.md](docs/HOWTO.md#install-on-linux-office-servers-linux-desktop) and [docs/server.md](docs/server.md). The Linux build has not been run on the office servers yet.

The beginner guides (the first-use tour with its **Guide** button, and the **Workflow tutorial** on the Workflows screen) are on by default. To turn them off for a setup, set `AGENT_BENCH_GUIDES=off` before starting the app (also in the desktop app), for example `AGENT_BENCH_GUIDES=off npm run app` (PowerShell: `$env:AGENT_BENCH_GUIDES="off"; npm run app`).

Agents live in `agents/<name>/agent.json` and `prompt.md`. Skills are Markdown files in `agents/<name>/skills/`. Workflows are JSON files in `workflows/`; they can also be edited in the browser. Turn off Lab tools to hide the owner's Evals tab.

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

