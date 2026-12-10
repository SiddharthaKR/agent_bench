# Build a basic harness: tools, hints, skills and RAG in one Python file

[`basic_harness.py`](basic_harness.py) is a complete harness in about 300 lines of plain Python (3.9+, standard library only). This guide walks through it part by part: what each part does, how to change it, and what we measured with each idea in Agent Bench.

A **harness** is the program around the model. The model only writes text. The harness decides what the model sees, runs real tools on what it writes, sends the errors back, and asks a judge the model never sees whether the result is right.

```
spec ──► prompt (rules + skills + RAG notes) ──► model ──► RTL
                         ▲                                  │
                         │                       tools: compile, public test, extra tools
                         └── error + hint ◄── failed ◄──────┤
                                                            ▼ passed or out of drafts
                                                  hidden judge ──► PASS / FAIL
```

## Run it

Same setup as the Node kit ([SETUP.md](../SETUP.md)): Icarus Verilog 12+ on PATH and the server address in `HARNESS_SERVER_187` (or `HARNESS_SERVER_126`).

```sh
cd shareable-harness-v1/python
python -m unittest test_basic_harness                              # 5 checks, no server needed
python basic_harness.py models  --server 187                       # list model IDs
python basic_harness.py compare --server 187 --model <ID>          # raw vs harness on the 2 demo tasks
python basic_harness.py compare --server 187 --model <ID> --verilogeval ../verilog-eval --split dev --limit 5
```

On Windows use `py` instead of `python` if `python` is not found.

Add the optional parts one at a time:

```sh
python basic_harness.py harness --server 187 --model <ID> --skills auto          # preloaded skills
python basic_harness.py harness --server 187 --model <ID> --skills ondemand      # the model asks for skills
python basic_harness.py harness --server 187 --model <ID> --rag ../skills        # RAG over a folder of documents
```

## The parts, in file order

### 1. Model: `chat()`

One HTTP call to any OpenAI-compatible server (LM Studio, Ollama, vLLM). Temperature 0, so runs repeat as closely as the server allows. To use another provider, change only this function.

### 2. Tools: `simulate()` and `EXTRA_TOOLS`

A tool is a program the harness runs on each draft: here the Icarus compiler and the public smoke test. **The harness calls the tools, not the model.** The model only sees the result.

Add your own tool as a Python function that takes `(code, workdir)` and returns `(ok, log)`, then add it to the list:

```python
def no_initial_blocks(code, workdir):
    found = re.search(r"\binitial\b", code)
    return not found, "initial blocks do not synthesize; set start values with the reset instead."

EXTRA_TOOLS = [no_initial_blocks]
```

A failed tool goes back to the model like a compiler error, as `CHECK_FAILED (no_initial_blocks)` with its log. `yosys_synth` in the file is a ready example that runs Yosys synthesis (needs `yosys` on PATH).

> **Measured in Agent Bench:** when the *model* chose and called tools itself, 151 of 655 calls were wasted (90 tried to write a testbench, 21 simulated a file that did not exist). Running the tools *for* the model removed that waste. That is why tools here are run by the harness.

### 3. Hints: `HINTS`

A hint is one line that explains a compiler message in plain words. It is sent right under the error:

```python
HINTS = [
    (r"is not a valid l-value", "only a reg can be assigned in an always block; a wire needs assign."),
    (r"Unknown module type", "write exactly one module named TopModule and instantiate no other modules."),   # your new one
]
```

Add a hint when you see the same compiler message fail many times in your runs. Keep it to one line about that one mistake.

> **Measured:** hints helped. On held-out, 5 problems failed to compile, got the hint and then passed.

### 4. Skills: `load_skills()`, `preload_skills()`, `skill_menu()`

A skill is a **whole guide** on one topic, a Markdown file in `../skills/` with a small header:

```markdown
---
name: gray-code
description: Gray-code counters and conversions.
match: \bgray\b
---
A Gray-code counter changes one bit per step. Convert binary to Gray with g = b ^ (b >> 1).
```

There are two ways to give skills to the model:

| `--skills` | How | Who chooses |
|---|---|---|
| `auto`, `all`, or names | **Preloaded:** the guides go into the prompt before the model starts | The harness (the `match` regex on the spec), or you |
| `ondemand` | **On demand:** the prompt lists names; the model replies `SKILL: <name>` to read one | The model |

To add a skill, drop a new `.md` file into `../skills/`. Both the Python and the Node harness pick it up.

> **Measured on Gemma 4 E4B:** neither raised the score. Preloaded: 25.0 vs 24.0 of 39 (noise is about 3). On demand: 18 → 19 on the problems where the model loaded one, and it asked for a skill named "none" 32 times. A small model is bad at choosing. A larger model may do better: measure it.

### 5. RAG: `build_index()`, `retrieve()`

RAG (retrieval) splits a folder of documents into paragraphs and adds the **few paragraphs** that best match the spec to the prompt. The difference from skills: a skill is a whole guide picked by name; RAG picks small pieces from any documents by their words.

This file uses the simplest retrieval that works: score each paragraph by the rare words it shares with the spec (TF-IDF), keep the top 3.

```sh
python basic_harness.py harness --server 187 --model <ID> --rag ../skills          # the skill guides as documents
python basic_harness.py harness --server 187 --model <ID> --rag C:/docs/my-notes   # any folder of .md or .txt
```

To use better retrieval (embeddings, a vector store, AMD document search), replace only `build_index()` and `retrieve()`; the loop stays the same.

> **Measured:** not yet. The fair test for RAG is designed but not run. Treat any RAG result as unknown until you run raw vs harness with and without `--rag` on `--split dev` several times.

### 6. Prompts: `SYSTEM`, `SUFFIX`, `RULES`

Raw uses VerilogEval's own prompt, unchanged, so it is the standard benchmark. The harness adds `RULES`: seven short lines aimed at the mistakes small models make most.

> **Measured:** the rules helped. 8 problems whose raw answer did not compile were right on the first harness draft.

### 7. The loop: `solve()`

1. Build the prompt: rules, preloaded skills, the skill menu, RAG notes.
2. Ask the model. If it asks for a skill, add it and ask again.
3. Take the RTL out of the reply; refuse code that prints or stops the simulation (`refuse()`), so the code cannot fake the judge's result.
4. Compile and run the public test, then the extra tools.
5. On failure: send back the first error lines plus hints, keeping **only the latest draft** in the conversation (small models lose track of long histories). Up to 3 drafts.
6. Judge the last draft with the hidden testbench. Raw gets exactly one draft and the same judge.

## What a small local model needed, in one table

| Idea | What it is | Verdict on Gemma 4 E4B |
|---|---|---|
| Rules in the prompt | 7 short lines, every task | Helped |
| Compile every draft and send the error back | Tools run by the harness | Helped: compile errors fell from 29 to 2 |
| Hints next to the error | One line per known message | Helped |
| Skills, preloaded | Whole guides chosen by spec keywords | No clear gain |
| Skills, on demand | The model chooses guides | No clear gain; many wasted requests |
| Tools called by the model | The model decides when to compile or simulate | Wasted 151 of 655 calls |
| RAG | Paragraphs retrieved from documents | Not measured yet |

The pattern: **short knowledge, delivered at the moment it is needed, chosen by the harness and not the model.**

## How to test a change fairly

1. Change one thing (a hint, a skill, a tool, a RAG folder).
2. Run `--split dev` before and after, 3 times each, on the same model.
3. Keep it only if the gain is bigger than about 3 of 39. Then confirm once on `--split heldout`, and never tune on held-out.

The Node kit (`bench.mjs`) does the repeats and saves full traces; use it for numbers you report. This file is for learning and quick experiments.
