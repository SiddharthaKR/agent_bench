# Agent Bench: first-use guide

This guide repeats the tour the app shows the first time it opens. Press **Guide** at the top of the app to see the tour again. Its text lives in `web/src/guide/steps.ts`; a test checks that every step title below matches, so edit both together.

To start the app: `npm run app` (browser, http://localhost:4600) or the desktop app.

## 1. Pick a model server and agent
At the top, **Model server** chooses which model answers. Servers are set in `config.json` (your own overrides go in `config.local.json`). **Agent** chooses the instructions and tools it works with. The status shows **Connected** when the app server is up.

## 2. Open your project
In **Work**, open a project folder. **Set up this project** (or **New project**) runs a starter: a new or existing Vivado project, a block design kept in Tcl, an HLS kernel, a Vitis app, or an existing Git HDL repo. It writes `project.json` with build, sim and lint commands that the agent can use as tools. See `docs/HOWTO.md` to add your own.

## 3. Ask the agent
Type a task in the Work chat. The agent reads files, runs project commands and edits code. Each change is checkpointed, so you can step back to an earlier state. Plan mode makes the agent propose a plan before it acts.

## 4. Use the terminal
The bottom panel has a real terminal. Add tabs and split panes like tmux. Errors from Vivado, XSIM, HLS and Python appear in Problems, so you can jump to the line.

## 5. Run a workflow
**Workflows** chain agent steps and command steps, for example: add a feature, build, check timing. Run one from this screen, or let the agent start one with its `run_workflow` tool. Saved runs keep each result.

## 6. See what happened
**Trace** shows every model call and tool call of a session, with time and tokens, so you can see where the agent went wrong.

## 7. Change agents and skills
**Agents** lets you edit an agent's instructions, skills and MCP servers, or **Import skill**.

## 8. Calculators
Fixed/float and hex conversion, float bit patterns (float32, float16, bfloat16), CORDIC, CRC and MMCM settings. The agent can use the same calculators as tools.

## 9. Open this guide again
Press **Guide** at the top any time. The full guide is `docs/GUIDE.md`.

## More
- `docs/ARCHITECTURE.md`: how the parts fit together.
- `docs/GLOSSARY.md`: the words used in the app.
- `docs/WORKFLOW-GUIDE.md`: create a workflow, step by step, with a worked example.
- `docs/HOWTO.md`: add models, commands, tools, skills, workflows and starters.
- `examples/`: samples (evaluation, ZCU208, PyRPL) that can be deleted safely.
