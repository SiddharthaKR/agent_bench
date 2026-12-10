# Setup guide: from nothing to your first raw vs harness result

About 15 minutes. Each step says what you should see. If you see something else, check [Troubleshooting](#troubleshooting) at the end.

You will need:
- a computer with Windows, Linux or macOS
- network access to the model server (.126 or .187), from step 4 on

## Step 1. Install Node.js and Icarus Verilog

**Node.js 20 or newer:** download it from [nodejs.org](https://nodejs.org/) (the LTS version), or on Ubuntu use `sudo apt install nodejs`.

**Icarus Verilog 12 or newer:**

| System | Command or download |
|---|---|
| Windows | Installer from [bleyer.org/icarus](https://bleyer.org/icarus/). Tick "add to PATH". It installs to `C:\iverilog\bin`. |
| Ubuntu / Debian | `sudo apt install iverilog` |
| macOS | `brew install icarus-verilog` |

Open a **new** terminal (so it sees the new PATH) and check:

```sh
node --version      # v20 or higher
iverilog -V         # Icarus Verilog version 12.0 or higher
```

## Step 2. Get the kit

Either clone the repository and go into the folder:

```sh
git clone <repository URL>
cd <repository folder>/shareable-harness-v1
```

or unzip `shareable-harness-v1.zip` and `cd` into it. There is nothing to install: no `npm install`.

## Step 3. Check it works, without a model

```sh
node bench.mjs replay
```

This re-checks six recorded answers from the real benchmark with your Icarus. The last lines should be:

```
Result (hidden judge)
  raw      1/6 passed
  harness  5/6 passed
```

If you see this, Node, Icarus and the kit are working. Optionally run the tests: `node --test test/bench.test.mjs` (all should pass).

## Step 4. Connect to a model server

The kit talks to any OpenAI-compatible server (LM Studio, Ollama, vLLM). Ask your team for the address of server .126 or .187; it looks like `http://<address>:1234/v1`.

Set it for this terminal:

```powershell
$env:HARNESS_SERVER_187 = 'http://<address>:1234/v1'    # Windows PowerShell
```
```sh
export HARNESS_SERVER_187='http://<address>:1234/v1'     # Linux / macOS
```

For .126 use `HARNESS_SERVER_126`. If the server needs a key, also set `HARNESS_SERVER_187_API_KEY`.

Check the connection and see which models are loaded:

```sh
node bench.mjs models --server 187
```

You should see one model ID per line, for example `gemma-4-e4b-it`. Copy the one you want to test.

## Step 5. First live run, on the two demo tasks

```sh
node bench.mjs compare --server 187 --model <ID>
```

The same model solves two small tasks twice: once **raw** (one answer, no checks) and once with the **harness** (compile, hint, up to 3 drafts). Both are scored by a hidden testbench the model never sees. It ends like this:

```
Result (hidden judge)
  raw      1/2 passed
  harness  2/2 passed
  pairs    harness only 1, raw only 0, both 1, neither 0
```

Your numbers depend on the model. Two tasks are a smoke test, not a score.

## Step 6. The real benchmark: VerilogEval

Download VerilogEval once (inside `shareable-harness-v1`, or anywhere and pass its path):

```sh
git clone https://github.com/NVlabs/verilog-eval
git -C verilog-eval checkout c498220d0a52248f8e3fdffe279075215bde2da6
```

Start small, then go bigger:

```sh
node bench.mjs compare --server 187 --model <ID> --verilogeval verilog-eval --split dev --limit 5            # 5 problems, a few minutes
node bench.mjs compare --server 187 --model <ID> --verilogeval verilog-eval --split dev --repeat 3           # 39 problems, 3 times
node bench.mjs compare --server 187 --model <ID> --verilogeval verilog-eval --split heldout                  # 117 problems, the real score
```

- `dev` (39 problems) is for trying changes. `heldout` (117) is for reporting. Never tune on held-out.
- One run can move by about 3 problems out of 39, so use `--repeat 3` before you believe a difference.
- A small local model takes about 4 s per problem raw and 18 s with the harness. The default limit is 120 s per problem (`--seconds`).

## Step 7. Read the result

Every run prints its folder, for example `runs/compare-OT9lH5/`. Inside it:

| File | What it holds |
|---|---|
| `summary.json` | One row per task and arm: verdict, model calls, time, skills used |
| `<task>/repeat-1/<arm>/trace.jsonl` | Every step: each draft, check, hint and the final verdict |
| `<task>/repeat-1/<arm>/draft-N/reply.txt` | The model's exact reply for draft N |
| `<task>/repeat-1/<arm>/draft-N/TopModule.sv` | The RTL taken from that reply |

Verdicts: `PASS` (0 mismatches), `COMPILE_ERROR`, `MISMATCH` (compiles, wrong behaviour), `TIME` (out of time), `NO_CODE` / `UNSUPPORTED_RTL` (no usable module), `MODEL_ERROR` (server problem).

## Step 8 (optional). Try skills, or add your own

```sh
node bench.mjs skills                                                    # list the skill guides
node bench.mjs compare --server 187 --model <ID> --skills auto          # preloaded skills
node bench.mjs compare --server 187 --model <ID> --skills ondemand      # the model asks for skills
```

To add a skill, hint or tool, see [Extend the harness yourself](README.md#extend-the-harness-yourself).

## Step 9 (optional). Run it on the Pi agent, as Agent Bench does

```sh
npm install                                                              # once: installs Pi
node bench.mjs compare --server 187 --model <ID> --engine pi
```

See [PI.md](PI.md) for what changes and how to add a Pi tool.

## Troubleshooting

| You see | What to do |
|---|---|
| `Cannot run iverilog` | Icarus is not on PATH. Open a new terminal after installing, or set `IVERILOG` and `VVP` to the full paths of `iverilog` and `vvp`. |
| `Set HARNESS_SERVER_187 ...` | Step 4: set the server address in **this** terminal. |
| `Cannot list models on .187 (fetch failed)` | The address is wrong or the server is not reachable from your computer: check VPN, the port, and that the model server is running. |
| `Pick --model from: ...` | Copy one of the listed IDs exactly into `--model`. |
| `No VerilogEval dataset at ...` | Step 6: clone VerilogEval, and pass the clone folder (the one that contains `dataset_spec-to-rtl`). |
| Many `TIME` verdicts | The model is slow or the server is busy. Raise `--seconds 300`, or run when the server is free. |
| `MODEL_ERROR` | The server returned an error. Check that the model is loaded and has enough context (at least 8k tokens). |
| Raw and harness both low | Normal for a weak model on hard problems. Compare the two arms, not the absolute score. |

The command exits with code 2 if a run had infrastructure errors (Icarus or server), so scripts can tell those apart from wrong answers.
