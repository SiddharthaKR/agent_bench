# Verilog harness kit (v1)

A small, readable version of the Agent Bench harness. It shows one idea: **the same local model writes more correct Verilog when a program around it compiles every draft and sends the error back with a hint.**

It runs from a terminal. You need **Node.js 20+** and **Icarus Verilog** (`iverilog` and `vvp` on PATH, or set `IVERILOG` and `VVP` to their full paths). No `npm install`.

The slides are in [`slides/local-model-fpga-harness.pptx`](slides/local-model-fpga-harness.pptx).

## 1. See it work in 10 seconds (no model server)

```sh
node bench.mjs replay
```

This replays **real answers from Gemma 4 E4B** recorded during the Agent Bench VerilogEval held-out run (2026-11-15): the raw one-shot reply and the harness's drafts for six problems. Each draft is compiled again **now** with your Icarus, the hint comes from this kit's hint library, and the final answer is scored by VerilogEval's hidden testbench.

```
Prob026_alwaysblock1
  raw      judge: COMPILE_ERROR  (TopModule.sv:13: error: out_alwaysblock is not a valid l-value ...)
  harness:
    draft 1: COMPILE_ERROR  TopModule.sv:13: error: out_alwaysblock is not a valid l-value in TopModule.
             hint: only a reg can be assigned in an always block; a wire needs assign.
    draft 2: PASS
  harness  judge: PASS           (0 mismatches in 219 samples)
...
Result (hidden judge)
  raw      1/6 passed
  harness  5/6 passed
```

The six were picked to show each kind of outcome, including one problem the harness lost (`Prob033`). They are examples, not the score. The full held-out result was raw 49/117, harness 64/117.

## 2. Run a live model from server .127 or .187

Point the kit at the server's OpenAI-compatible URL (LM Studio, Ollama, vLLM):

```powershell
$env:HARNESS_SERVER_187 = 'http://<server-187-address>:1234/v1'   # PowerShell
```
```sh
export HARNESS_SERVER_187='http://<server-187-address>:1234/v1'    # bash / zsh
```

Use `HARNESS_SERVER_127` for the other server, and `HARNESS_SERVER_187_API_KEY` if it needs a key.

```sh
node bench.mjs models  --server 187                 # list model IDs
node bench.mjs raw     --server 187 --model <ID>    # raw only
node bench.mjs harness --server 187 --model <ID>    # harness only
node bench.mjs compare --server 187 --model <ID>    # both, paired per task
```

Without `--verilogeval` these use the two demo tasks in `tasks/`. For the real benchmark:

```sh
git clone https://github.com/NVlabs/verilog-eval
git -C verilog-eval checkout c498220d0a52248f8e3fdffe279075215bde2da6
node bench.mjs compare --server 187 --model <ID> --verilogeval verilog-eval --split heldout
```

`--split dev` (39 problems), `heldout` (117) or `all` (156). Add `--limit 5` for a quick try and `--repeat 3` for a fairer number: one run can be off by 2 to 3 problems.

## What raw and harness mean

| | Raw | Harness |
|---|---|---|
| Prompt | VerilogEval's own spec-to-RTL prompt | Same prompt + 7 short Verilog rules |
| Drafts | 1 | up to 3 (`--drafts`) |
| Checks | none | compile every draft; run the public smoke test if the task has one |
| Feedback | none | first compiler lines + a one-line hint |
| Judge | hidden testbench | the same hidden testbench |

The model never sees the judge, in either arm. Temperature 0, 4,096 tokens per reply, 120 s per trial (`--seconds`).

## The code (about 500 lines)

```
bench.mjs             command line: replay, models, raw, harness, compare
harness/loop.mjs      the loop: draft -> guard -> check -> hint -> revise -> judge
harness/prompts.mjs   raw prompt, Verilog rules, feedback message
harness/hints.mjs     compiler error -> hint (Agent Bench's built-in rules)
harness/icarus.mjs    compile, simulate, judge with Icarus
harness/guard.mjs     take RTL out of a reply; refuse code that prints or stops the simulation
harness/model.mjs     OpenAI-compatible client for .127 and .187
tasks/                two demo tasks: spec, public smoke test, hidden judge
recorded/             six real held-out runs (spec, VerilogEval test and reference, raw reply, harness drafts)
slides/               the presentation
test/                 node --test test/bench.test.mjs
```

Start with `harness/loop.mjs`: the five numbered steps are the whole idea.

## Reading a run

Every run writes `runs/<command>-<id>/`:

- `summary.json` - every trial's verdict, model calls and time
- `<task>/repeat-1/<arm>/trace.jsonl` - one line per event: `draft`, `check`, `feedback` (with the hint), `verdict`
- `draft-N/reply.txt` and `draft-N/TopModule.sv` - what the model wrote
- `judge/compile.log`, `judge/simulate.log` - the hidden judge's output

Exit code 0 means the run completed; 2 means a setup, server or tool error.

## What this kit is and is not

- It is a **teaching copy** of the Agent Bench loop, kept small enough to read in one sitting. The full harness also has file tools, skills, a port check, repeat detection and project-aware compiles. Numbers you measure here are new measurements, not the deck's.
- A simulation pass means the supplied tests pass. Synthesis, timing and board behaviour need their own checks.
- `recorded/` contains VerilogEval files (MIT licence, see `recorded/VERILOG-EVAL-LICENSE`) and model output from our own runs.
- Keep `runs/` local if your specs or generated RTL are private.
