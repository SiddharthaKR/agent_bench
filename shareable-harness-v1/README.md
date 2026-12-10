# Verilog harness kit (v1)

A small, readable version of the Agent Bench harness. It shows one idea: **the same local model writes more correct Verilog when a program around it compiles every draft and sends the error back with a hint.**

It runs from a terminal. You need **Node.js 20+** and **Icarus Verilog 12 or newer** (VerilogEval's testbenches need 12). No `npm install`.

| System | Install Icarus |
|---|---|
| Windows | Run the installer from [bleyer.org/icarus](https://bleyer.org/icarus/) (12.0 or newer) and tick "add to PATH". It installs to `C:\iverilog\bin`. |
| Ubuntu / Debian | `sudo apt install iverilog` (Ubuntu 24.04 and newer ship 12) |
| macOS | `brew install icarus-verilog` |

Check with `iverilog -V`. If `iverilog` and `vvp` are not on PATH, set `IVERILOG` and `VVP` to their full paths.

The slides are in [`slides/local-model-fpga-harness.pptx`](slides/local-model-fpga-harness.pptx).

**New here?** Follow [SETUP.md](SETUP.md): install, check, connect a server, first result, step by step. **Want to build your own?** [python/README.md](python/README.md) explains a basic harness in one Python file, with tools, hints, skills and RAG. **Want it closer to Agent Bench?** [PI.md](PI.md): add `--engine pi` to run the harness arm on the Pi agent, as Agent Bench does.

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

## 2. Run a live model from server .126 or .187

Point the kit at the server's OpenAI-compatible URL (LM Studio, Ollama, vLLM):

```powershell
$env:HARNESS_SERVER_187 = 'http://<server-187-address>:1234/v1'   # PowerShell
```
```sh
export HARNESS_SERVER_187='http://<server-187-address>:1234/v1'    # bash / zsh
```

Use `HARNESS_SERVER_126` for the other server, and `HARNESS_SERVER_187_API_KEY` if it needs a key.

```sh
node bench.mjs models  --server 187                 # list model IDs
node bench.mjs raw     --server 187 --model <ID>    # raw only
node bench.mjs harness --server 187 --model <ID>    # harness only
node bench.mjs compare --server 187 --model <ID>    # both, paired per task
```

Without `--verilogeval` these use the two demo tasks in `tasks/`. For the real benchmark:

```sh
git clone https://github.com/NVlabs/verilog-eval     # run inside shareable-harness-v1, or pass its path below
git -C verilog-eval checkout c498220d0a52248f8e3fdffe279075215bde2da6
node bench.mjs compare --server 187 --model <ID> --verilogeval verilog-eval --split heldout
```

`--split dev` (39 problems), `heldout` (117) or `all` (156). Add `--limit 5` for a quick try and `--repeat 3` for a fairer number: one run can be off by 2 to 3 problems.

### Set time and retry limits

```sh
node bench.mjs compare --server 187 --model "<ID>" --time 180 --retries 2
```

- `--time N` gives each task and arm a drafting window in seconds (1–3,600, default 120). The final judge runs separately with its own tool timeouts. `--seconds` is the equivalent option.
- `--retries N` allows up to N additional harness drafts after the first (0–11, default 2). Use `--retries 0` for one harness draft with checks. Raw mode still submits one draft. `--drafts N` sets the total including the first draft.

Use one spelling for each limit. `--repeat N` runs more independent trials.

## What raw and harness mean

| | Raw | Harness |
|---|---|---|
| Prompt | VerilogEval's own spec-to-RTL prompt | Same prompt + 7 short Verilog rules |
| Drafts | 1 | up to 3 by default (`--retries 2`) |
| Checks | none | compile every draft; run the public smoke test if the task has one |
| Feedback | none | first compiler lines + a one-line hint |
| Judge | hidden testbench | the same hidden testbench |

The model never sees the judge in either arm. Both arms use temperature 0, up to 4,096 tokens per reply and a 120-second drafting window by default.

## What is in the harness, and why

The kit keeps only the parts that measurably helped in Agent Bench (Gemma 4 E4B, VerilogEval). Each part is one small file.

| Part | What it does | File | Evidence |
|---|---|---|---|
| **Compile tool** | Icarus compiles every draft before it can be submitted | `harness/icarus.mjs` | Answers that do not compile: 29 raw → 2 harness (117 held-out) |
| **Public smoke test** | Runs a short visible testbench if the task has one (`tasks/*/public.sv`); its `$fatal` message goes back to the model | `harness/icarus.mjs` | Catches behaviour bugs a compiler cannot see, e.g. async vs sync reset |
| **Hints** | Adds a one-line cause under a known compiler error | `harness/hints.mjs` | 5 held-out problems failed to compile in the loop, got the hint and then passed |
| **Verilog rules** | Seven short rules appended to the prompt (reg vs wire, declarations at module level, sync reset, sized constants) | `harness/prompts.mjs` | 8 raw compile failures were right on the first harness draft |
| **Retry loop** | Up to 3 drafts; only the latest draft and its failure stay in context | `harness/loop.mjs` | Needed for the compile and hint fixes above |
| **Guard** | Accepts plain RTL only; refuses code that prints or stops the simulation | `harness/guard.mjs` | Keeps the score honest: only the judge can print `Mismatches:` |
| **Hidden judge** | VerilogEval's own testbench, same for raw and harness, never shown to the model | `harness/icarus.mjs` | Makes raw vs harness a fair comparison |

The hints are Agent Bench's built-in compiler rules, with the wording unchanged:

| Compiler says | Hint the model gets |
|---|---|
| `... is not a valid l-value` | only a reg can be assigned in an always block; a wire needs assign. |
| `Unable to bind wire/reg/memory` | this name is not declared in this module. |
| `Syntax in assignment statement l-value` | check the line above for a missing semicolon or end. |
| `concatenation operand ... has indefinite width` | inside { } every constant needs a size, for example 4'd14. |
| `syntax error` on `14'sd-8192` | a sized constant cannot contain a minus sign; write -8192. |
| `syntax error` on a declaration inside `always` | declare localparam, parameter, wire, reg and integer at module level. |
| `Include file ... not found` | do not use `include; write one self-contained module. |

## Optional: skills

Skills are short Verilog guides from Agent Bench, in `skills/`. `--skills` works with `raw`, `harness` and `compare`: the chosen guides are added to the prompt of whichever arm runs. In `compare` both arms get the same guides, so the only difference is still the harness loop. Skills are **off by default** because on Gemma 4 E4B they gave no clear gain (see below). A different model on .126 or .187 may use them better, so measure it.

```sh
node bench.mjs skills                                        # list the guides and when each is picked
node bench.mjs raw     --server 187 --model <ID> --skills auto            # one answer + matching guides
node bench.mjs harness --server 187 --model <ID> --skills auto            # harness + matching guides
node bench.mjs compare --server 187 --model <ID> --skills auto            # both arms with the same guides
node bench.mjs harness --server 187 --model <ID> --skills reset-and-state # exactly these (comma-separated)
node bench.mjs harness --server 187 --model <ID> --skills all             # every guide
node bench.mjs harness --server 187 --model <ID> --skills ondemand        # the model asks for the guides it wants
```

| Skill | Picked by `auto` when the spec mentions |
|---|---|
| `reset-and-state` | reset, counter, state machine, FSM, states |
| `pipelining` | pipeline, latency, stages, valid |
| `signed-arithmetic` | signed, two's complement, overflow, sign extend |
| `fixed-point` | fixed point, saturation, rounding, Q formats, scaling |
| `bus-registers` | address map, register bank or map, read-back, AXI-Lite |
| `axi-stream-handshake` | tvalid, tready, AXI-Stream, handshake |

`auto` is a plain keyword match, the same idea as Agent Bench experiment C. It can over-match (a spec that says "there is no reset" still gets `reset-and-state`). On all 156 VerilogEval specs it picks `reset-and-state` 67 times, `pipelining` 6, `signed-arithmetic` 3 and `fixed-point` 2. Each run records the skills it used in `trace.jsonl` and `summary.json`.

### Preloaded or on demand?

| | Preloaded (`--skills auto`, `all`, or names) | On demand (`--skills ondemand`) |
|---|---|---|
| How | The harness puts the guides in the prompt before the model starts | The prompt lists each skill's name and one line; the model replies `SKILL: <name>` to read one |
| Who chooses | The harness (spec keywords) or you | The model |
| Cost | Longer prompt, no extra replies | One extra model reply per skill asked for |
| Measured in Agent Bench (Gemma 4 E4B) | Picked from the spec: 25.0 vs 24.0 of 39, same score, and the run recorded **about half the time** per problem (median about 17 s) | Model's choice: 18 → 19 solved on the 47 held-out problems where it loaded one; 32 times it asked for a skill named "none" |

For a small local model, **preloaded beat on demand**: the same score, fewer replies, and no wrong skill names. Neither raised the score on VerilogEval. What did help were the **short rules that are always in the prompt** and the **hints after an error**. A larger model may choose skills well, so try both:

```sh
node bench.mjs harness --server 187 --model <ID> --verilogeval verilog-eval --split dev --repeat 3 --skills auto
node bench.mjs harness --server 187 --model <ID> --verilogeval verilog-eval --split dev --repeat 3 --skills ondemand
```

Each run records the skills used in `summary.json` and every on-demand request as a `skill_request` line in `trace.jsonl`.

**A fair skills test** changes only the skills, on the same model and tasks. Run it for raw, harness or compare:

```sh
node bench.mjs harness --server 187 --model <ID> --verilogeval verilog-eval --split dev --repeat 3
node bench.mjs harness --server 187 --model <ID> --verilogeval verilog-eval --split dev --repeat 3 --skills auto
```

Compare the pass counts of the two runs. Count it as a gain only if it is larger than the run-to-run noise (about 3 of 39), then confirm it on `--split heldout`. To add your own skill, see "Extend the harness yourself" below.

## What is not in the harness by default, and why

| Left out | What we measured in Agent Bench |
|---|---|
| **Skills** (optional, `--skills`) | No clear gain on Gemma 4 E4B. Auto-picked skills scored 25.0 vs 24.0 of 39 (noise is about ±3). On the 47 held-out problems where the model loaded a skill, the harness solved 19 vs raw 18. The model also asked 32 times for a skill named "none". One case did help (a reset guide), so skills may matter for other models or real projects: try them with `--skills`. |
| **RAG** (retrieving documents, e.g. AMD Ross) | Not measured. A fair 2×2 test is designed but not run. VerilogEval specs are self-contained, so there is little to retrieve. |
| **Model-written testbenches** | Hurt. Small models write wrong expected values, then "fix" correct code. Blocking them took dev from 19 to 24 of 39 and the time per problem from 115 s to 18 s. |
| **Several drafts and voting** | Hurt on one GPU: 5 drafts with a simulation vote scored 23 vs 28.5 of 39 (Gemma 4 12B), because the extra replies queue up and time out. |
| **File tools, port check, repeat detection** | They exist in full Agent Bench for multi-file projects. A single-module benchmark does not need them. |

To try RAG yourself, put the retrieved text into a skill file (or a new message in `messagesFor` in `harness/prompts.mjs`) and run the fair test above. Keep a change only if it wins by more than the noise.

## Extend the harness yourself

Three things are designed to be added without touching the loop: a **skill**, a **hint** and a **tool**. After any change, run `node --test test/bench.test.mjs`, then measure it (see "A fair test" at the end of this section).

### Add a skill (a guide the model reads)

1. Copy an existing guide: `skills/reset-and-state.md` → `skills/my-skill.md`.
2. Edit the header. `match` is a regex tested against the spec, case-insensitive, used by `--skills auto`:

   ```markdown
   ---
   name: gray-code
   description: Gray-code counters and conversions.
   match: \bgray\b
   ---
   A Gray-code counter changes one bit per step. Convert binary to Gray with
   g = b ^ (b >> 1). Keep the binary count in a register and derive the Gray
   output combinationally, unless the spec says the Gray value is registered.
   ```

3. Write the guide below the header: a few rules and, if useful, a short example. Keep it short; every line costs prompt space on a small model.
4. Check it is picked: `node bench.mjs skills`.
5. Use it: `--skills gray-code` (by name), `--skills auto` (when `match` fits the spec) or `--skills all`.

Retrieved documents (RAG) can be tried the same way: paste the retrieved text into a skill file and run it with `--skills <name>`.

### Add a hint (a one-line cause for a compiler message)

Add an entry to `RULES` in `harness/hints.mjs`. `message` is matched against each compiler error; `line` (optional) against the source line the error points to:

```js
{ id: "unknown-module", message: /Unknown module type/,
  fix: "write exactly one module named TopModule and instantiate no other modules." },
```

The hint is added under the compiler lines the next time that error appears. Check it quickly (it prints `[]` until your rule matches):

```sh
node -e "import('./harness/hints.mjs').then(h => console.log(h.hintsFor('TopModule.sv:3: error: Unknown module type: adder', 'x')))"
```

### Add a tool (a check on every harness draft)

Add an entry to `EXTRA_CHECKS` in `harness/checks.mjs`. It runs after a draft compiles and passes the public test, in the harness arm only:

```js
{
  name: "verilator-lint",
  run: (file, dir) => {
    const r = runTool("verilator", ["--lint-only", "-Wall", file], dir);
    return r.status === 0 ? { ok: true } : { ok: false, log: r.log || r.error };
  },
},
```

- `run(file, dir)` gets the draft's `TopModule.sv` and a scratch folder. Return `{ ok: true }`, or `{ ok: false, log }` with the text the model should see.
- A failure goes back to the model like a compiler error, as `CHECK_FAILED (<name>)` with the first lines of `log` and any matching hint. Add hints for your tool's common messages.
- `checks.mjs` already contains a Verilator lint and a Yosys synthesis example, switched off. Uncomment one if the tool is on your PATH. On Windows, `runTool` needs the tool as an `.exe` on PATH.
- A tool can be anything you can call from Node: a script, a Python check, a regex over the file.

### A fair test of your change

Change one thing at a time, on the same model and tasks, and repeat:

```sh
node bench.mjs harness --server 187 --model <ID> --verilogeval verilog-eval --split dev --repeat 3      # before
node bench.mjs harness --server 187 --model <ID> --verilogeval verilog-eval --split dev --repeat 3      # after your change
```

For a skill, the "after" run is the same command plus `--skills <name>`. Keep the change only if it gains more than the run-to-run noise (about 3 of 39), then confirm it once on `--split heldout`. Never tune on held-out: that set is how you show the gain is real.

## The code (about 690 lines, plus 235 for the optional Pi engine)

```
bench.mjs             command line: replay, skills, models, raw, harness, compare
harness/loop.mjs      the loop: draft -> guard -> check -> hint -> revise -> judge
harness/prompts.mjs   raw prompt, Verilog rules, feedback message
harness/hints.mjs     compiler error -> hint (Agent Bench's built-in rules)
harness/icarus.mjs    compile, simulate, judge with Icarus
harness/guard.mjs     take RTL out of a reply; refuse code that prints or stops the simulation
harness/skills.mjs    optional skills: load skills/*.md and pick them for a spec
harness/checks.mjs    extra tools run on every harness draft (add yours here)
harness/pi.mjs        optional --engine pi: the harness arm on the Pi agent (npm install first)
harness/model.mjs     OpenAI-compatible client for .126 and .187
python/               a basic harness in one Python file (tools, hints, skills, RAG) and its guide
skills/               six Verilog guides from Agent Bench (used only with --skills)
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
