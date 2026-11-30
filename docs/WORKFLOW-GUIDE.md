# How to create a workflow

> **New to workflows?** Press **Workflow tutorial** on the Workflows screen: it builds the example below with you, step by step, in a new `workflow-tutorial` folder.

A **workflow** is a list of steps that Agent Bench runs in order on your project folder. Plain code runs the steps; the model is used only inside **agent steps**. Use one when you do the same loop again and again, for example: write the RTL → simulate → if the simulation fails, go back and fix the RTL.

## The three things a step can be

| Step | What it does | Uses the model? |
| --- | --- | --- |
| **Agent step** | An agent (from the Agent menu) does a task, for example "write `counter.v`". | Yes |
| **Command step** | Runs a command in the project folder, for example a simulator or a build. | No |
| **If it fails** (on any step) | Where to go when this step fails: **Stop and ask me**, or **Go back to step N**, at most **Most rounds** times. | – |

A command step **fails** when the command exits with a non-zero code, or prints a line with `FAIL`, `ERROR` or `MISMATCH` (lines that report zero, such as `Error count: 0`, do not count).

## Worked example: write a counter, simulate it, fix until it passes

**Goal:** the agent writes `counter.v`; Icarus Verilog simulates it with your testbench `tb_counter.v`; if the testbench fails, the agent fixes the RTL, up to 3 times.

### 1. Give the project a `sim` command

In your project folder, create `project.json` (or use **Set up this project** in Work, then edit it):

```json
{
	"commands": {
		"sim": { "run": "iverilog -g2012 -o sim.out counter.v tb_counter.v && vvp sim.out", "label": "Simulate", "seconds": 120 }
	}
}
```

Your testbench should print `FAIL` (or `ERROR`) when a check fails, and `PASS` at the end.

### 2. Make the workflow in the app

1. Open **Workflows** (left bar) and press **New workflow**.
2. **Name:** `Counter: write, simulate, fix`.
3. **Task for this run:** `Write an 8-bit up counter with synchronous reset and enable.`
4. Under **Variables**, press **Add variable**: name `rtl`, value `counter.v`. Now `{rtl}` in any step means `counter.v`.
5. Press **Add step** (step 1):
   - **Type:** Agent step, uses the model.
   - **Step name:** `Write the RTL`. **Agent:** FPGA agent (or General).
   - **Task:** `{task} Write it in {rtl}. Do not change tb_counter.v.`
6. Press **Add step** (step 2):
   - **Type:** Command step, no model.
   - **Step name:** `Simulate`. **Run:** Command from project.json. **Project command name:** `sim`.
   - **If it fails:** Go back to step 1: Write the RTL. **Most rounds:** 3.
7. The pill at the top turns **Saved** on its own.
8. Press the run button. Each step card shows its result; a failed simulation sends its output back to step 1 and the loop runs again.

### 3. The same workflow as a file

The app saves it as `workflows/<id>.json`. You can also write this file by hand:

```json workflow-example
{
	"id": "counter-loop",
	"name": "Counter: write, simulate, fix",
	"task": "Write an 8-bit up counter with synchronous reset and enable.",
	"vars": { "rtl": "counter.v" },
	"protect": ["tb_counter.v"],
	"steps": [
		{
			"id": "rtl",
			"type": "agent",
			"agent": "fpga",
			"name": "Write the RTL",
			"task": "{task} Write it in {rtl}. Do not change tb_counter.v.",
			"maxSeconds": 300
		},
		{
			"id": "sim",
			"type": "command",
			"name": "Simulate",
			"projectCommand": "sim",
			"timeoutSec": 120,
			"onFail": { "goTo": "rtl", "maxRounds": 3 }
		}
	]
}
```

`"protect"` lists files no agent step may change (here the testbench, so the agent fixes the design and not the test).

## Useful options

- **Step enabled:** untick it to skip a single step in a run without deleting it.
- **Pause for me after this step:** the run stops after the step so you can look before it goes on.
- **Run only once, keep the result in later rounds:** for a step that should not repeat on every loop, such as writing the testbench.
- **Start from / Stop after:** run only part of a workflow, for example just the simulation.
- **Server, Model, Temperature, Most tool calls, Time limit** on an agent step override the defaults for that step only (for example a big model for the hard step).
- **Escalate:** an agent step can list fallback servers (`"escalate": ["<server>", ...]` in the JSON). With **Escalate to a bigger model** on in Settings, the step moves to the first reachable one after 2 failed checks.
- **Custom command** instead of a project command: type the command line in **Command**, for example `make sim`.
- The agent can start a workflow itself with its `run_workflow` tool, and every run is saved, so you can come back to it.

## Draft with AI

Press **Draft with AI** on the **Workflows** screen, describe the goal, and press **Draft**. The model uses your project commands (`project.json`), agents, and example workflows to build a draft, then opens it in the editor marked **Draft — not saved**.

- **Big model by default:** set `"draftServer": "<server name>"` in `config.json` or `config.local.json`; if unset, it uses the current server and reminds you once.
- **New commands:** if the draft proposes new commands for `project.json`, **Accept** or **Remove** each one at the top. **Save** writes the workflow and accepted commands; **Discard** or leaving the screen drops the draft without writing anything.
- **From chat:** agents with the optional `propose_workflow` tool (off by default on General and FPGA) can draft a workflow and show **Draft ready — open in Workflows** without saving or running it.

## Run it from the terminal

```
npm run workflow -- counter-loop <project folder> "Write an 8-bit up counter with synchronous reset and enable."
```

## More

- The workflow list is a dropdown with search; workflows are grouped as yours, starters, examples or evaluation, by the folder they are loaded from.
- Two ready-to-run examples: `workflows/example-network-packet-monitor.json` (terminal, bounded packet capture, Wireshark) and `workflows/example-rtl-waveform.json` (write, simulate, view the VCD). Set the network one's host and interface variables first.
- Ready-made workflows to copy: `workflows/vivado-feature.json` (RTL → testbench → sim → synth → timing), `workflows/hls-kernel.json`, `workflows/vitis-app.json`, `workflows/bd-update.json`.
- Adding a new kind of step for developers: see "Add a new workflow step type" in [HOWTO.md](HOWTO.md).
