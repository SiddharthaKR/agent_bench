# Agent Bench: first-use guide

This guide repeats the first-use tour and expands the in-app **Help** page. When **Beginner guides** is enabled, press **Help** at the top of the app for a section-by-section, plain-language reference. The first-use tour text lives in `web/src/guide/steps.ts`; a test checks that every step title below matches, so edit both together. To hide guides and Help for a whole setup, start the app with `AGENT_BENCH_GUIDES=off`, or switch **Beginner guides** off in Settings.

To start the app: `npm run app` (browser, http://localhost:4600) or the desktop app.

## 1. Pick a model server and agent

LM Studio servers have a second top-bar selector populated from the endpoint's live `/v1/models` response. Use **Settings → Scan LM Studio models** after a load or unload; there is no periodic background scan. The exact selection is carried into chats, workflows, evaluations, traces, and saved result rows.
At the top, **Model server** chooses which model answers. Servers are set in `config.json` (your own overrides go in `config.local.json`). **Agent** chooses the instructions and tools: **General** is a plain assistant (read, edit, run a shell command), **FPGA agent** knows HDL work. The status shows **Connected** when the app server is up.

## 2. Open your project
In **Work**, open a project folder. **Set up this project** (or **New project**) runs a starter: a new or existing Vivado project, a block design kept in Tcl, an HLS kernel, a Vitis app, or an existing Git HDL repo. It writes `project.json` with build, sim and lint commands that the agent can use as tools. See `docs/HOWTO.md` to add your own.

The left column has folding sections like VS Code (▾/▸ on the header, × to close); closed parts come back from **Show closed panel**. Drag any edge to resize a panel.

## 3. Ask the agent
Type a task in the Work chat. The open file goes with your message as its path, and any lines you selected go as text; they show as chips above the box, and × leaves one out. Each change is checkpointed, so you can step back to an earlier state. New sessions detect a bounded project profile (languages, build systems, important files, configured checks and a compact source map). After a source edit, the agent gets one reminder to run a relevant check; the walkthrough says **Verified**, **Check failed**, **Check is stale**, or **Not verified**. Both behaviours have independent Settings switches. Plan mode makes the agent propose a plan before it acts. The session list (top of the chat) has rename and delete on each row.

**YOLO · auto-approve** is an explicit choice for the current session. It approves pending and later edits, commands and tool permission requests, including cloud previews. Normal agent questions still wait for an answer; tool validation and plan-mode restrictions still apply. It starts off for new sessions, and its state is saved with that session.

## 4. Use the terminal
The bottom panel has a real terminal. Add tabs and split panes like tmux. **Send to agent** puts the selected text (or the last 60 lines) into the message box. Errors from Vivado, XSIM, HLS and Python appear in Problems, so you can jump to the line.

**Problems** collects recognized file/line errors and warnings from commands. **Output** keeps the agent's command results, including completed shell output, after its final answer. A command without a recognized diagnostic can appear in Output while Problems stays empty.

## 5. Run a workflow
**Workflows** chain agent steps and command steps, for example: add a feature, build, check timing. Press **Draft with AI** to generate a draft workflow from a goal (reviewed before saving; uses `draftServer` in config when set), run one from this screen, or let the agent start one with `run_workflow`. Saved runs keep each result. You can uncheck **Step enabled** on any step to skip it in a run. New to workflows? Press **Workflow tutorial**, or read `docs/WORKFLOW-GUIDE.md`.

Two runnable starters demonstrate the complete tool paths: **Example: terminal, packet capture, and Wireshark** checks configured hosts, pauses for review, makes a bounded capture, fetches its PCAP, and points to the Wireshark button; **Example: RTL simulation and waveform viewing** writes a small counter and VCD testbench, compiles, simulates, then points to the built-in waveform view or GTKWave. Set the network workflow's host and interface variables to names from `config.local.json` before running it. The Terminal split layout is intentionally manual—the workflow measures through configured hosts, while the bottom Terminal panel is your independent view of shells and commands.

With **Lab tools** enabled, **Evals** starts at **Model and hardware**. Select model servers and run the default performance workflow for latency, token throughput, prefill and concurrency reports. **Model quality** offers independently checked VerilogEval tasks with Quick check, All tasks and Choose tasks. RTLLM, CVDP and repository project tasks remain available. Watch run output, use Stop when needed, and reopen saved history. See `examples/eval/README.md` for prerequisites and CLI options.

## 6. See what happened
**Trace** shows every model call and tool call of a session, with time and tokens, so you can see where the agent went wrong.

Opening Trace refreshes the list and selects the current chat. Filter by model, agent, status, session or task/session text. The list refreshes while visible and explains when filters hide the current chat.

## 7. Change agents and skills
**Agents** lets you edit an agent's system prompt, tools, skills and MCP servers. Search the contained Enabled and Available lists, then use Enable or Disable. Global skills appear with a Global library label and are enabled by reference, without copying the file. The libraries are the app data and repository `skills/` folders, `~/.agents/skills`, and `~/.codex/skills`; they support Markdown files and `<skill>/SKILL.md`. Local same-name skills take precedence. **+ New skill** and **Import skill** remain available.

## 8. Calculators
Fixed/float and hex conversion, float bit patterns (float32, float16, bfloat16), CORDIC, CRC and MMCM settings. The agent can use the same calculators as tools.

## 9. Settings
The gear at the bottom of the left bar: **Show model thinking**, **Render Markdown** for agent answers, **Send open file and selection**, **Chat context and per-answer notes** (off by default; enables the `+ Session` summary picker and **+ Notes** below each AI answer), **Sticky folder rows**, **Beginner guides**, **Load project notes in new sessions**, **Notes limit**, and the **Theme** (dark or light), plus the **Harness** group: **Automatic project understanding** and **Verify source edits** (both on by default and independently optional), **IP pins up front** (on for `fpga` by default), **Compile after every edit** (off by default; applies to `fpga` when on), **Vivado log digest** (summarizes long Xilinx tool logs and saves the full log to `.agentbench/logs/`), **GTKWave button** (shows **Open in GTKWave** in the wave viewer when GTKWave is installed), **Wireshark button** (shows **Open in Wireshark** on fetched pcaps when Wireshark is installed), and **Ask before every remote command** (asks before every `host_run` and `host_start` command, including measurement commands), and **Escalate to a bigger model** (off by default; after 2 failed checks in one run, switches to the next reachable server in the agent or step's `escalate` list). Your choices are saved for you.

## 10. Network results, Save run and compare
Network measurement tools (`net_iperf`, `net_counters`, `net_capture`, `net_latency`, `net_expect`) show a collapsed results card in the Work chat and on workflow step results. Click to open throughput-over-time charts, changed counters (drops and errors in red), capture flow tables, and pass/fail verdicts. Press **Save run** to write a run under `net-results/` in your project; opening a `net-results/*.json` file shows the full card and a **Compare with…** picker for A vs B bars, overlaid throughput lines, and numeric differences.

In Work, choose **Network and Wireshark** from the **Tutorials** menu in the agent chat header for an interactive guide to SSH host configuration, bounded captures, saved results, and Wireshark. It never starts commands or traffic for you.

Choose **RTL waveforms** in the same menu to create a safe counter practice folder, manually run its simulation command, and inspect the generated VCD in the built-in wave viewer.

## 11. Cloud helper
Off by default. Turn on **Cloud helper** in the gear menu (Harness group) and pick a provider (Copilot CLI, Gemini or GitHub Models). Agents that list `ask_cloud` (FPGA, General, DPU) can then ask it a question. Before anything leaves your PC, names, addresses, hosts, paths and part numbers are replaced by placeholders, and you see the exact text with **Send**, **Edit** or **Cancel**. Edit the list under **Edit redaction list…**. Each project can set `cloudPolicy` to `never`, `ask` (default) or `auto`. Every message is logged in `.agentbench/cloud-log.jsonl`.

## 12. Open Help again
When **Beginner guides** is enabled, press **Help** at the top any time. It opens the in-app reference; this fuller guide is `docs/GUIDE.md`. The first-use tour still calls this final step **Open this guide again**.

## More
- `docs/ARCHITECTURE.md`: how the parts fit together.
- `docs/GLOSSARY.md`: the words used in the app.
- `docs/WORKFLOW-GUIDE.md`: create a workflow, step by step, with a worked example.
- `docs/HOWTO.md`: add models, commands, tools, skills, workflows and starters.
- `docs/plan-big-models.md`: what was built and what comes next.
- `examples/`: optional evaluation, private target RFSoC base-design and ASG/scope samples, and PyRPL samples.
