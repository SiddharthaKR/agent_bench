# Run the harness on the Pi agent (`--engine pi`)

Agent Bench, where the deck's numbers come from, runs its agent loop on **Pi** (`@earendil-works/pi-agent-core`). By default this kit uses a plain loop with no framework. If you want a run closer to the Agent Bench experience, add `--engine pi`.

It is the same kit and the same command, with only the harness arm's loop changed. Raw, the checks, the hints, the rules, the skills, the draft limit and the hidden judge are shared, so plain and Pi results can be compared directly.

## Plain vs Pi

| | `--engine plain` (default) | `--engine pi` |
|---|---|---|
| Who runs the compiler | The harness, after every reply | The harness, after every `write_file` call |
| What the model does | Writes the module; the harness takes it out of the reply | Decides when to call tools: `write_file`, and `read_skill` with `--skills ondemand` |
| Conversation | Only the latest draft and its error | The full tool conversation, managed by Pi |
| Install | Nothing | `npm install` once (Pi is an optional dependency) |
| Same as Agent Bench? | Same checks and judge, simpler loop | Same agent library and `@tool` text format as Agent Bench, fewer tools |

## Setup

Do [SETUP.md](SETUP.md) steps 1 to 4 first (Node, Icarus, the kit, a server). Then, once, inside `shareable-harness-v1`:

```sh
npm install
```

This installs only Pi (`@earendil-works/pi-agent-core` and `pi-ai` 1.4.0, the versions Agent Bench uses) and `typebox`. npm may warn that it skipped an install script; that is fine.

## Run it

```sh
node bench.mjs harness --server 187 --model <ID> --engine pi
node bench.mjs compare --server 187 --model <ID> --engine pi                                  # raw vs Pi harness
node bench.mjs compare --server 187 --model <ID> --engine pi --verilogeval verilog-eval --split dev --repeat 3
node bench.mjs harness --server 187 --model <ID> --engine pi --skills ondemand                # the model may call read_skill
```

The header says `harness engine: pi`, and `summary.json` records `"engine": "pi"`. A run looks like:

```
sync-reset
  harness:
    draft 1: COMPILE_ERROR  TopModule.sv:2: error: q is not a valid l-value in tb.dut.
             hint: only a reg can be assigned in an always block; a wire needs assign.
    draft 2: PASS
  harness  judge: PASS           (0 mismatches in 63 samples)
```

To compare the two engines, run the same `harness` command with and without `--engine pi`, on the same model and split, with `--repeat 3`.

## How the model calls a tool

As in Agent Bench, tools are written as plain text in the reply, not as JSON tool calls, because small local models write text blocks more reliably:

```
@tool write_file
---
module TopModule (input clk, input reset, input d, output reg q);
  always @(posedge clk) q <= reset ? 1'b0 : d;
endmodule
@end
```

The result comes back as the next message, `Result of write_file:`, with the compiler lines and a hint. If the model forgets the block and just writes a module, the harness treats it as `write_file`. If it calls a tool that does not exist, it is told which tools exist.

The run ends when the check passes, the drafts run out (`--drafts`, default 3), the model makes 3 × drafts requests, or time runs out (`--seconds`).

## Add a tool to the Pi engine

Tools are in `tools` in [`harness/pi.mjs`](harness/pi.mjs). A Pi tool is an object with a name, a description, a `typebox` schema for its arguments and an `execute` function:

```js
const lintFile = {
  name: "lint", label: "lint", description: "Run Verilator lint on the last written TopModule.",
  parameters: Type.Object({}),
  execute: async () => {
    const r = runTool("verilator", ["--lint-only", "-Wall", final], dir);   // import runTool from "./icarus.mjs"
    return result(r.status === 0 ? "lint clean" : r.log, r.status !== 0);
  },
};
const tools = [writeFile, lintFile, ...(menu.length ? [readSkill] : []), invalid];
```

Then describe it in `toolGuide()` so the model knows the `@tool lint` form. A check that should run on **every** draft without the model asking belongs in `harness/checks.mjs` instead ([README, "Add a tool"](README.md#add-a-tool-a-check-on-every-harness-draft)). Both engines run it.

## What to expect

The deck's harness numbers were measured with Agent Bench on Pi, with more tools than this kit. In those runs the model wasted 151 of 655 tool calls (writing testbenches, simulating missing files, asking for a skill named "none"). That is why the plain engine runs the checks itself, and why this Pi engine gives the model only `write_file` and `read_skill`.

`--engine pi` has been tested in the kit only against a stand-in server, not yet measured on a real model. Run the comparison above before you rely on either engine's number for a model.
