# Plan: Agent Bench, an AI-first editor for local models (approved 2026-11-28)

## Goal

One place for AI development with local models, replacing VS Code + Copilot, opencode and Codex for daily work. It is built on pi-agent-core. It is focused on AI-driven development, not on being a general editor.

- **Light:** short prompts and few tools, so local models stay fast. No bulk of tools and text like Copilot or opencode sends.
- **Transparent:** see what the AI is doing live: each step, tool call, file change, tokens per second and time.
- **Extensible:** import skills and MCP servers in a few clicks.
- **Harness loops built in:** agent, workflows, checks, retry. They are measured with evals, so changes are kept only when they help.
- **Your work first:** FPGA RTL, DPU and GPU projects, and building Agent Bench itself.
- **Models:** gpt-oss-120b and Qwen 27B on the Mac Studio, Gemma 4 26B on 172.20.1.126, all through LM Studio.

Rule from *Building Effective Agents*: the simplest thing that works; add a step only when a measurement shows it helps.

## Form

**A desktop app is the priority** (Siddhartha, 2026-11-28): Agent Bench opens as its own window from the Start menu or a desktop icon, like VS Code, not as a browser tab. It is built with Electron around the same code: the Node server runs inside the app and the window shows the same UI, so nothing is rewritten. It runs on Windows (this laptop) and Linux (the servers). The browser version keeps working from the same code for remote use, but the app comes first.

## Approach

Improve the current app step by step (its screens, engine and server stay); no rewrite from scratch.

## Phases

### Phase 1: Big models work well (done, commit 7a6857d; not yet measured on the servers)

- Per-server time limit, reply cap and context size.
- Entries for the Mac Studio models.
- Handling of gpt-oss and Qwen reasoning.
- The slowest-5% time and tool calls per problem in reports.

Brief: `briefs/big-models-phase1.md`.

### Phase 2: Editor core, the professional UI (2a done, 81aa80f; 2b done, 283c21c)

1. **Mock-up, approved 2026-11-28** (https://claude.ai/artifact/AWw4ZKYFdVNiL6zBXsdw4z): one window with:
   - Left: a file tree and search.
   - Centre: editor tabs, with a diff view for AI changes.
   - Right: the agent panel, with chat, live steps and tool calls, tokens per second, time and context use.
   - Bottom: terminal, problems (compile, lint, sim) and run output.
   - Top bar: project, model server, agent or workflow.
2. **Editor:** stay on CodeMirror 6 (already used, small and fast), with Verilog/SV, C/C++/CUDA, Python, TS and JSON highlighting, tabs, and find in files.
3. **AI changes as diffs:** accept or reject each file or hunk; undo the whole agent turn.
4. **Terminal panel:** run your commands; the agent's commands show there too.
5. **Live view:** the existing traces, shown inline while the model works (tokens per second, time to first token, each tool call with its result).

### Phase 2c: Sessions and resizable panels (done, f1442a2)

- **Sessions:**
  - Several sessions per project, listed in the agent panel: new, switch, rename, delete.
  - Each session is saved to disk, so it survives a restart and can be resumed.
  - Today there is one session at a time, kept only in memory.
- **Resizable panels:** drag the edges of the file tree, the agent panel (chat) and the bottom panel. Sizes are remembered.
### Phase 2d: Context and memory for local models (done, 282d0a0; chars/3 fix 755b67e)

The problem: a local model has a small context. Today the harness keeps the first message and the last 6 messages whole, and shortens older tool output to 3 lines. There is no budget in tokens, no summary and no memory across sessions. Ideas from *Building Effective Agents* (sections 2.4, 6, 9 and 13.3), each measured before it stays:

1. **A budget in tokens:**
   - Trim by the server's `contextTokens`, not by message count.
   - The context figure shows used of max, and warns near the limit.
2. **Compaction:** near the budget, one model call summarises the older turns (goal, decisions, files changed, open problems) and the summary replaces them. The full history stays in the trace.
3. **Notes that persist** (structured notes):
   - A short `.agentbench/NOTES.md` per project, with the goal, decisions, what works and what's open.
   - The agent reads it at the start of every session and updates it at the end. You can edit it too.
   - This is the memory across sessions.
4. **Just-in-time context:** paths and search results instead of whole files; the agent reads only the lines it needs (tools exist; add project search).
5. **Subagents with a fresh context** for big side jobs (testbench, verifier exist). They return a short summary, not their whole history.



### Phase 2e: Safety and review for real project work (done, commit a9ee468)

Research and reasons: `docs/research/2026-11-28-harness-features.md`.

- **Checkpoints** (from Cline): the previous content of files the agent writes is saved per turn. You can restore the files, the chat, or both, to any turn. This is separate from your git commits.
- **Plan and Act modes** (from Cline and Antigravity): Plan mode is read-only. The agent writes a numbered plan; you approve it, and then it acts. Off by default.
- **Walkthrough at the end of each turn** (from Antigravity): what changed, which checks ran and their results, built from the trace by code.
- **Project instructions:** `AGENTS.md` in the project root, read at every session start (done in 2d).

### Phase 2f: Desktop app (done, commit 4153ce4; Linux build not yet run)

- An Electron app that starts the Agent Bench server inside itself and opens one window with the editor; no terminal or browser needed.
- **Linux is the office target:** the AppImage is built on the office Linux server from source (`npm install`, then `npm run desktop:dist`). Installers and build output are never committed or pushed; the Windows build is only a local test on the laptop.
- Native menus, the window title shows the project, "Open folder" uses the system dialog (no more typed paths), and the last project is remembered.
- The model servers and settings stay as they are (`config.json` and `config.local.json`).
- The browser version keeps working from the same build.

### Phase 2g: A real terminal (done, 91652e8; Electron/Linux pty not yet run on the server)

xterm.js + node-pty, like VS Code: real shells (vim, htop, ssh, interactive Vivado Tcl, tmux itself) with tabs, tmux-like splits and shells that keep running. "Send to agent" copies a pane's last lines into the chat; the agent never types into a terminal. Two packages, approved by Siddhartha. If node-pty cannot load, the old one-shot terminal is used. Brief: `briefs/terminal-2g-real.md`.

### Phase 3: Skills, MCP and agents, easily imported (done, commit d5a6062)

- **Skills:** import a folder, a git URL or a `SKILL.md` file (Claude style); list, turn on or off, and edit them.
- **MCP:** add a server from a form or a pasted JSON (the same format as Claude Code and VS Code), test the connection, and pick which tools the agent may use (few tools keep local models fast).
- **Agents:** a prompt, skills and tools per agent (exists; give it a clear screen).
- **Skills learned from sessions** (a guarded version of Hermes Agent's loop):
  - After a session whose check passed, the agent proposes a new skill or a patch to one, built from the trace.
  - You approve, edit or decline it.
  - It goes live only if the dev or project task score does not drop.
  - Unused skills are listed for you to remove; none are removed automatically.

### Phase 4: Your toolchains (done, f2fb3af; office servers use Vivado and Vitis only, no Yosys)

- **Your own tools for the agent, without code:**
  - A command tool: a name, a one-line description, and a command such as `yosys -p "synth; stat" {files}` or a Vivado batch script, defined in `project.json`. The agent can call it, gets the output trimmed with a hint, and it shows as a step in the feed.
  - Anything that has an MCP server (code-graph and visualizer tools, docs search and others) is added on the MCP screen, as Phase 3 describes.
  - Each agent turns on only the tools it needs, because every extra tool makes the prompt longer and local models slower.

- A `project.json` per project: build, sim, lint and synth commands, used as one-click buttons and by the agent's checks. Examples for:
  - Icarus, Verilator, Yosys and Vivado batch (FPGA)
  - Vitis HLS
  - DPU = NVIDIA DOCA (BlueField): basic commands only for now, `meson setup build` then `ninja -C build`, and running the built app
  - Python scripts (any check script; a non-zero exit code means failed)
  - nvcc / CUDA (GPU)
  - npm test (Agent Bench)
- Problems panel: errors from these tools are parsed and clickable, and sent to the agent with the existing hints.
- **Repo map** (from Aider): a short, token-budgeted list of files with their modules and ports, from tree-sitter (Verilog/SV, C/C++, Python, Tcl), so the model finds the right file in big Vivado and PyRPL repos.

### Phase 4b: Workflow and editor additions (done, 627cb43; run_workflow in the last stage)

Asked for by Siddhartha on 2026-11-28:
- **Image preview:** PNG, JPG and SVG files open in a preview tab instead of the text editor (for example a graph written by a Python script step).
- **Run part of a workflow:** "Start from step" and "Stop after step N", so a run can redo only the sim and plot, or stop before a slow step. Earlier steps' files are reused as they are on disk.
- **A model server per agent step:** each agent step can pick its server (for example `mac-gptoss` for writing RTL and `office` Gemma 26B for the testbench), on top of today's per-step model, temperature, tools and time limit.
- Already possible, no change: a workflow of only command steps runs with no AI at all.
- **Agent can start a workflow (maybe):** a `run_workflow` tool, so a chat can say "run sim-plot and fix what fails".

### Phase 4c: Tool library for everyday FPGA work (done: 4c-1 3005050, presets/float 63d4358, 4c-2 cff38f6, readability 9637893)

Asked for by Siddhartha on 2026-11-28. A built-in library of ready commands. You switch each one on per project, or import your own. Each one is a `project.json` command template with `{placeholders}` (top module, part, tcl file), so the user sees exactly what runs. Vivado and Vitis come first; nothing needs Yosys.
- **Simulation:** xvlog/xelab/xsim compile and run, rerun one testbench, a waveform dump (`.wdb`/VCD), Icarus and Verilator where installed.
- **Vivado project and block design:** open or create the project from tcl; `write_project_tcl` and `write_bd_tcl` to keep the BD as text in git; `validate_bd_design`; generate output products and the HDL wrapper; upgrade IP (`report_ip_status`, `upgrade_ip`); list BD cells, ports and the address map.
- **Build:** synth, impl, bitstream and XSA export (`write_hw_platform`), out-of-context synth of one module, reports (utilization, timing summary, clock interaction, DRC, methodology, power), parsed into Problems.
- **Constraints:** XDC checks (`report_clocks`, `check_timing`, unmatched constraints).
- **Vitis HLS:** csim, csynth, cosim, export IP; latency and resource summary from the report.
- **Board and runtime (RFSoC board, RFSoC-PYNQ, PyRPL):** copy the bitstream and `.hwh` to the board over ssh/scp, run a PYNQ overlay or PyRPL script remotely, program over JTAG (`hw_server`, `program_hw_devices`), read ILA/VIO data.
- **Data and plots:** Python scripts that plot sim CSV, compare with a golden model, or show an FFT/spectrum for RF data, shown with the 4b image preview.
- **Calculators (built in, no toolchain needed; a small panel and also agent tools):**
  - float ↔ fixed point (Qm.n, signed/unsigned, rounding and saturation modes, shows the error), for one value or a whole CSV column
  - hex / binary / decimal / two's complement, bit slicing and sign extension
  - bit growth for adds and multiplies, accumulator width for N terms
  - clock: period ↔ frequency, MMCM/PLL ratios, CDC and FIFO depth from burst and rate
  - RF and DSP: SNR and ENOB from bit width, dB conversions, NCO frequency word, decimation and sample rates (RFSoC)
  - memory: BRAM/URAM count for a width × depth, AXI address ranges
- **Simulation and checking flow:** testbench writes CSV → Python plot (image preview) → golden-model compare (Python/NumPy model, tolerance in LSBs, first mismatch shown in Problems) → a fixed-point-vs-float error report.
  - CORDIC: angle, magnitude, sin/cos for N iterations and a width; shows the gain (K) and the error per iteration
  - CRC: any polynomial, width, init, reflect and xor-out; checks a value and generates a parallel Verilog/VHDL CRC module
- **Register map generator:** one YAML or SystemRDL file → SV/VHDL AXI-Lite register block, C header, Python (PYNQ MMIO) driver and a Markdown/HTML table. Wraps PeakRDL or corsair if installed, with a small built-in YAML version otherwise.
- **Open-source tools as optional templates. Safety rule: Agent Bench never downloads or installs code or packages** (no `pip install`, no git clone, no fetched scripts). A template only calls a tool the user already installed. It checks first with `which`/`--version` and shows "not installed" instead of running anything. The built-in calculators and the register generator are Agent Bench's own code, with no new dependencies. The agent is never given an install command as a tool. Known tools (from web search on 2026-11-28):
  - testbenches: cocotb, cocotbext-axi (AXI/AXIS bus models), pyuvm, VUnit
  - lint and format: Verible (SV lint/format), svlint, Verilator `--lint-only`, sv2v
  - registers: PeakRDL (SystemRDL), corsair, rggen, Cheby (YAML → HDL, C, Python)
  - fixed point and DSP: fxpmath, NumPy/SciPy (filter design, FFT), crcmod
  - waves and docs: GTKWave or Surfer for VCD, WaveDrom timing diagrams, bitfield register pictures
  - project build: FuseSoC and Edalize (drive Vivado from one core file), hdl-make
  - board: openFPGALoader (programming), PYNQ and PyRPL Python APIs
  - IP libraries to read from: alexforencich verilog-axis / verilog-ethernet, ZipCPU cores (CORDIC, FFT)
- **Our own small versions instead of foreign packages, as global tools** (decided 2026-11-28; plain TypeScript, tests first, no new dependencies). They ship with the app and work in every project with no `project.json`; a project can switch any of them off:
  - fixed point (instead of fxpmath), CORDIC, CRC with HDL output, number bases, bit growth, clock/FIFO, RF/DSP, BRAM sizing
  - register map: YAML → AXI-Lite SV, C header, PYNQ MMIO Python and an HTML table (instead of PeakRDL/corsair)
  - golden compare: two CSVs with a tolerance in LSBs, first mismatch shown in Problems
  - Waveform debugging for the agent (text, since local models read text far better than pictures):
    - `wave_signals`: the signal tree with widths
    - `wave_window`: chosen signals between t0 and t1 as a compact table (one row per change, hex values, a row cap)
    - `wave_find`: the first time a condition holds (e.g. `valid && !ready`, `dout != 0x3F`, X or Z on a bus)
    - `wave_diff`: two VCDs (good run vs bad run) or a signal vs a golden CSV, giving the first divergence and the signals around it
    - xsim writes VCD with `open_vcd; log_vcd [get_objects -r /*]; run all; close_vcd` (a template in the sim command); Icarus with `$dumpfile`
  - Waveform viewer for you: a simple SVG wave view of chosen signals in the preview tab, which also opens at the time `wave_find` reported. GTKWave/Surfer open instead if installed.
  - WaveDrom-style timing picture as SVG from a small JSON, shown in the image preview
  - SV/VHDL testbench skeleton from a module's ports (uses the repo-map parser)
  - simple lint rules on the repo-map parse: unused ports, width mismatch on instances, missing default in case
  - Not rewritten (too big; use only if already installed): cocotb, Verible, Verilator, FuseSoC, openFPGALoader.
- **DPU (DOCA):** `meson setup build`, `ninja -C build`, run the built app.
- **Housekeeping:** clean Vivado output (`.Xil`, `*.runs`, `*.cache`), tail the newest `vivado.log`, git diff of the BD tcl.
- **Import your own:** from a tcl or Python script, a folder of scripts, or another project's `project.json`, with the same preview-then-import step as skills. Imported tools are project-only unless marked global.
- Each tool says whether the agent may run it (short checks) or it stays a button (long builds, anything that touches the board).
- Tests first: every template is valid and fills its placeholders, import keeps names unique, board tools are never agent tools by default.

### Phase 4d: Git option and parallel agents across two servers (done, 030093e + scope fix 22a24d6; not yet run on .187/.126)

Siddhartha has two model machines (2026-11-28): the Mac Studio on .187 (gpt-oss-120b, Qwen 27B) and an A100 on .126 (Gemma 4 26B). Each can run its own agent at full speed, so parallel work now pays off across servers. It does not pay off on one server.
- **Git, when the folder is a repo:** a Changes view (`git diff` against HEAD); an optional session branch with one commit per turn (the walkthrough is the message); an optional isolated session in a git worktree, for code-only repos only and never by default for Vivado folders.
- **Parallel across servers:** "try on both". The same task runs as two sessions, one per server, each in its own worktree (or a copy of the sources for non-git folders, without Vivado output). Both run the same project checks (sim/lint). The user sees both diffs and check results side by side and keeps one.
- **Parallel workflow steps:** steps marked `parallel` with different servers (e.g. RTL on .187, testbench on .126 from the same spec) run at the same time. A join step then runs the checks.
- **All of this is off by default and opt-in each time.** A normal session stays one agent, on one server, in your folder, with file checkpoints. Git features appear only in git repos and only when switched on. "Try on both" is a button you press for one task. Parallel steps run only if a workflow marks them.
- Never two agents on the same server at once (they would only slow each other down).
- Tests first: worktree create and clean-up, the keep-one merge, parallel steps really overlapping in time with fake servers, and the same-server guard.

### Phase 5: Better harness loops (built, 527fa44; measuring on the servers is for the owner; now in examples/eval)

- **Cheap-first workflow:** answer once, check it, and start the agent loop only on failure. Kept only if it beats raw and the plain harness on dev and held-out, per model.
- **Project task set:** real changes in your Vivado projects, each with a hidden check, so project work gets a score like VerilogEval. Projects chosen 2026-11-28:
  - **PyRPL** (FPGA design for the Red Pitaya).
  - **RFSoC-PYNQ RFSoC board base design:** `Study/RFSoC-PYNQ/boards/RFSoC board/base` (Vivado project).

  Tasks are changes or new features you would really make there. Each is checked by a simulation, a Vivado batch build or a script.
- Later: notes per project, and lint in the loop.

### Last stage: saved workflow and VerilogEval runs (done, 99e0daf, with run_workflow)

- Today a workflow run's state (which step, each step's status, the live view) and a VerilogEval run's live list live only in server memory (`src/server/http.ts` maps `runs` and `evalRuns`), so a restart loses them. Step traces and VerilogEval results are already on disk.
- Save each run the way 2c saves sessions, reusing its code.
- The Workflows screen lists past runs and reopens them read-only.

### Added on 2026-11-28 after the plan (all done)

- **Daily-work starters, skills and workflows** (44457be): general starters for new/existing Vivado projects, block-design projects, Vitis HLS and apps, and Git HDL repos; RFSoC board and PyRPL as deletable samples in `examples/rfsoc` and `examples/pyrpl`.
- **Evaluation as an example** (e4b8882): VerilogEval, cheap-first, project tasks, RTLLM 2.0, CVDP, the evaluation report (with FPGA Horizons metrics) and the Mac vs A100 perf workflow, all in `examples/eval`. Deleting it leaves a working app (checked both ways); a broken example cannot stop start-up (eb555de).
- **Full-quality server settings** (213b7eb): 3600 s, 32K tokens, high reasoning on the Mac; 1800 s on the A100.
- **Newcomer docs** (ac0b393): `docs/ARCHITECTURE.md`, `docs/GLOSSARY.md`, `docs/HOWTO.md`.

### Added on 2026-11-28 and 29 (done, merged to `master` and pushed on 2026-11-29)

- **Independent code check** (a coding agent, `docs/rounds/2026-11-28-full-check.md`): all 22 findings fixed and merged (fix/a, fix/b, fix/c). Among them: the quality gate passing failed compiles, eval start returning 500, the project boundary escaping through junctions, lost MCP saves, Windows process stop, and `Error count: 0` failing a step.
- **Top 10 improvement ideas** (`docs/rounds/2026-11-28-ideas-brainstorm.md`), all merged: paired wins/losses per model, stale-check marks, the exact tool call on errors, repo-map query, ask about selection, checkpoint restore preview, named project commands in workflows, timing-path comparison, block-design address review, HLS II check.
- **General agent** (679007f): a plain assistant, the default for new users, with read/edit and a new `run_shell` tool (it asks first when "Ask me before edits" is on).
- **Replies are never dropped quietly** (68c0044): tool calls sent in the server's own `tool_calls` field are run; a lost call is retried; a reply cut at the token limit is shown; thinking is shown live and folded.
- **Work screen, VS Code style**: compact buttons and colour hover, blue accent, folding section headers with ×, one "Show closed panel" dropdown, resizing to the edge, maximize for the terminal panel, sticky folder rows, the repo map as a folder tree, a visible text cursor, open-file and selection chips, rename/delete on each session row, "Send to agent" sends the selection, Speed keeps the last value, preset prompts removed.
- **Settings** (gear at the bottom of the left bar): show thinking, send file/selection, sticky folders, beginner guides, theme.
- **Guides**: the first-use tour, `docs/GUIDE.md`, `docs/WORKFLOW-GUIDE.md`, and the in-app **Workflow tutorial**, which builds a counter → simulate → fix workflow (checked with a real Gemma run). `AGENT_BENCH_GUIDES=off` hides them for a setup.
- **Fixes found while testing**: a blank page from an eval plug-in import cycle, agent saves dropping `repo_map`/`run_workflow`, a skill save dropping unsaved edits, the Windows lock on `run.json`, and the VerilogEval panel shown under every workflow.
- **Markdown renderer** (0a4f406): our own and safe (no raw HTML); wired into chat answers and the `.md` Preview in 6ebd41a.

### Added on 2026-11-30 (done, on `master`)

- **Chat approvals, skills, traces and evaluations** (b3ddfec, round note `docs/rounds/2026-11-30-chat-agents-traces-evals.md`): per-session YOLO switch; Output shows completed command results; searchable Enabled and Available lists on the Agents screen with global skills used by reference (`~/.agents/skills`, `~/.codex/skills`, repository and app-data `skills/`); traces refresh, follow the current chat and filter; **Evals** starts at **Model and hardware** (latency, decode, prefill and concurrency reports) and **Model quality** has Quick check, All tasks and Choose tasks. Scorecards are single-model (63fe4b3).
- **Workspace panels** can be closed, restored and resized (1eea923); chat context extras (`+ Session`, `+ Notes`) are opt-in (c71af70).
- **Example workflows**: terminal and packet capture with Wireshark, and RTL simulation with waveform viewing (31d0250, with the `network` agent; fixes in 5f5021b, 1009c24, 5c0f383, b04301c). Past workflow runs are collapsed (ceb0a7d).
- **Linux setup** (3e6ad88, e158755, 5d523c1, e8cb561; `docs/rounds/2026-11-30-linux-setup.md`): `scripts/linux/setup.sh`, `build-desktop.sh`, `install-desktop-entry.sh`; the menu-started app finds Icarus and Vivado on Linux; `docs/HOWTO.md` has the steps. Not yet run on the office servers.
- **Web and desktop in step** (804b3a9): `web/dist` is rebuilt when older than `web/src`, for `npm run desktop` and `npm run app`.
- **In-app Help** (271fae0): a section-by-section reference behind the **Help** button; `docs/GUIDE.md` repeats it.

## Next (planned, in order)

1. **Project notes, sessions and research (done: memory 4f4784b, research 06e9828):**
   - Project notes: "+ Notes" on an answer and "Save chat to notes" (the model drafts, you edit); a limit of 4000/8000/16000; trim, start new notes (archive) or raise the limit; gear settings "Load project notes in new sessions" (on) and "Notes limit".
   - "Continue from" a session (the new session gets a short summary of the old one) and session chips (a summary sent once with the next message).
   - Research, all off by default: a **Web research** agent (SearXNG `web_search`, as in the learning harness, and `web_fetch`) and an **Office knowledge research** agent (`knowledge_search` over an n8n graph-RAG webhook, the enterprise RAG once its API contract is known, and the learning harness knowledge). Both run as sub-agents in their own context and return a short answer with sources.
2. **Markdown (done, 6ebd41a)**: render chat answers (gear switch "Render Markdown", on by default) and a VS Code style **Preview** for `.md` files.
3. **Tool and MCP library (done, 9f1252a)**: MCP servers and connectors defined once (`config.local.json`); the Agents screen picks tools and MCP servers from that list ("+ Add tool", "+ Add MCP", "New MCP server…"); per-agent MCP definitions keep working.
4. **Enterprise RAG (not started, waiting for the owner)**: fill in the connector fields from the API contract; test against the real service.
5. **Server checks** (below; only the owner can run them). `big-models` was merged to `master` and pushed on 2026-11-29; later work is on `master`.

6. **Escalate to a bigger model** (asked for on 2026-11-29; build after network phase N1). A small model does the task; after N failed checks in one agent run, the same run moves to a bigger model with the trace so far and continues. Idea from PLAN_V5 S8 in the earlier RFSoC board harness (never measured there).
   - **Status 2026-11-29 evening:** — **done** (merged 56f19d2; works alongside item 8: the draft-model probe follows the escalated server)
   - Gear switch in the Harness group, off by default; per agent or step: an ordered list of fallback servers/models.
   - A model that is not loaded or not reachable is skipped with one log line; an empty list means no escalation.
   - The trace and the results card show which model finished the task.
   - Decided (2026-11-29): any failed check counts (compile, simulation, lint, timing, any project command); after 2 failed checks the run moves to the bigger model; it gets the full history (trimmed the usual way); once there it stays on the bigger model to the end of the run.
   - Measure on the Mac Studio (VerilogEval dev, time does not matter there): big alone, small alone, small then big after N failures, and big with speculative decoding (a small draft model from the same family, set up in LM Studio, no harness change).

7. **Draft a workflow with AI** (asked for on 2026-11-29; build after item 6). You describe the goal; the model writes the workflow; you review and save it. It never saves or runs a workflow by itself.
   - **Status 2026-11-29 14:30:** — **done** (0ad1a80)
   - Where: "Draft with AI" on the Workflows screen, and a `propose_workflow` tool for the chat agent (the draft opens on the Workflows screen).
   - The model gets the workflow format, the project's named commands (`project.json`), the agents and their skills, and one or two example workflows.
   - Checked before you see it: `validateWorkflow` (steps, jump targets, agents), and every command step must use a project command or be marked "new command" for you to confirm. On errors the model gets them back once to fix.
   - Meant for the big model (gpt-oss-120b or Qwen 27B); small models break the JSON and invent command names.
   - Later: the agent proposes changes to an existing workflow after watching its runs (for example a retry on a step that often fails), also only as a draft.
   - Decided (2026-11-29): drafts use the big model by default; a draft may add new project commands when they are worth it (each shown as "new command" for you to accept or remove before saving); an unsaved draft is discarded.

8. **Speculative decoding, only when compatible** (asked for on 2026-11-29). A server entry may name a draft model (`draftModel`); Agent Bench sends it to LM Studio as `draft_model` only after checking it works.
   - **Status 2026-11-29 14:30:** — **done** (ab84e9e)
   - Check once per server and model pair (at the first session or workflow run, cached until the app restarts or the entry changes): the draft model is listed by the server, and one tiny test request with `draft_model` succeeds. LM Studio refuses drafts that do not share the big model's tokenizer, so a refusal means "not compatible".
   - Compatible: speculative decoding is on for that server. Not compatible, not listed, or the server is not LM Studio: it stays off, with one plain line in the log and on the server's status ("Draft model off: not compatible with <model>"). Runs never fail because of the draft.
   - Gear switch in the Harness group, "Speculative decoding when compatible", **off by default** (owner, 2026-11-29); off means no draft is ever sent and no check runs.
   - The Speed figure in the chat panel shows "draft on" so you can compare tokens per second.
   - Decided (2026-11-29): no automatic switch-off when a run is slower (you judge by the Speed figure). When no draft is set, Agent Bench suggests one: a small model from the same family found on that server, shown as "Suggested draft: <model>" for you to accept; it never picks one by itself.

9. **CSV summary and plots** (asked for on 2026-11-29). For FPGA simulation output and other CSV data.
   - **Status 2026-11-29 evening:** — **done** (82b6a64)
   - `csv_summary(path, columns?, golden?, limits?)` for the agent: rows, per-column min / max / mean / RMS, the first rows that cross a limit, and the first sample where a column differs from a golden CSV (tolerance in LSB or absolute, as `golden_compare`). About 20 lines for a CSV of any size.
   - `csv_plot` as a tool and as a workflow step: pick a CSV, the columns, and the plot type you want (line, step, scatter, bar, histogram; FFT magnitude later), optional golden overlay and fixed-point Q format per column. The plot shows as a card in the chat or the workflow step, like the network results card.
   - **Save as PNG** on every plot (CSV plots, the network results charts, the wave view), for reports. Saved into the project (`plots/<name>.png`), name asked once.
   - Plain SVG in the existing theme, no new screen; works in light and dark.
   - Decided (2026-11-29): v1 plot types are line, step and scatter/XY (histogram and FFT later); opening a `.csv` shows the text with a Plot / Table toggle in the heading (like the Markdown Preview toggle); Save as PNG always uses light colours (white background) for reports.
   - Also decided (2026-11-29): the saved PNG is high resolution (at least 2x the screen size, thicker lines, larger axis labels and legend) so it stays clear in reports and when zoomed. **Same Y axis for all plots**: a "Lock Y axis" option sets one Y range (auto from all selected columns, or typed min/max) shared by every plot in a card, by A-vs-B comparisons and by several plots from one workflow, so they compare at a glance; off means each plot scales itself. The locked range is saved with the PNG and shown on it. **Grid lines**: a light grid on X and Y (on by default, a toggle to hide it), drawn on screen and in the saved PNG.

10. **Cloud and local working together, both directions** (asked for on 2026-11-29). Cloud providers at the office: **GitHub Copilot** and the **Gemini API** (no Claude or Codex); both directions work with both.
   - **Status 2026-11-29 evening:** — **10a done** (merged fe9fff8; tested with a fake runner only, the Copilot CLI is not installed on the laptop); **10b on hold** (owner, 2026-11-29; the MCP server for Copilot is not in the code)
   - **Mode A, local main, cloud helper (private).** Agent Bench with the local model holds the project and does all file work. A tool `ask_cloud(question)` asks the chosen cloud model when the local model is stuck. Before anything leaves: redaction (module and signal names, register and IP addresses, paths, part numbers, and your own confidential word list in `config.local.json` become placeholders), a preview you approve or edit, and a log of every outbound message in the project; placeholders in the reply are mapped back. Policy per project: never / ask each time (default) / automatic with redaction.
   - **Mode B, cloud main, local builder.** The cloud model plans and decides; the local model does the work on your machines: writing and editing files, running Vivado, simulations and tools, reading logs, boilerplate. Two ways in:
     - From GitHub Copilot (agent mode): Copilot calls Agent Bench, either as a terminal command (`npm run agent ... --answer-only`) or as an MCP server Agent Bench offers (Copilot agent mode supports MCP). Note: Copilot reads your open files itself, so Mode B with Copilot is not private.
     - From inside Agent Bench: a workflow or session whose planning step uses a Gemini API server (or GitHub Copilot, see the open question) and whose work steps use the local model.
   - A gear setting picks the mode per project (off / A / B) and the cloud provider (Copilot or Gemini). Off by default.
   - Decided (2026-11-29):
     - Calling GitHub Copilot: the **Copilot CLI** (non-interactive prompt, answer read back, like agy and other coding-agent CLIs), used for Mode A and for Agent Bench's own Mode B. For private Mode A it runs in an empty temporary folder with only the redacted question. GitHub Models with a GitHub token only as a fallback when the CLI is not allowed.
     - Redaction default list: module, signal and port names from the RTL; register and memory addresses; IP addresses and host names; file paths and folder names; FPGA part numbers; plus your own words (project and customer names). **You can edit, add or delete every entry**, including the default kinds (each kind can be switched off), in `config.local.json` and from an "Edit redaction list…" entry in the gear Harness group.
     - The MCP server for Copilot is built once, as part of this item; it also covers the earlier "local model as a helper" idea in the network plan's "Later" list.

11. **Terminal chat, `bench`** (asked for on 2026-11-29; mockup shown in the session). Type `bench` in a terminal tab of the app (or over ssh on a server) and chat with the agent there, like Pi in a terminal.
   - **Status 2026-11-29 evening:** — **done** (merged 139ddc6; unit and HTTP tests with a fake model, no live model turn yet; not in the packaged app, works from a checkout and over ssh)
   - Header line: agent, server, model, folder, and the Harness switches that are on.
   - Each tool call is one short line with its time; digests and compile results under it.
   - Edits ask `[y]es / [n]o / [d]iff` when "Ask me before edits" is on.
   - Slash commands: `/new`, `/agent`, `/server`, `/plan`, `/act`, `/compact`, `/stop` (or Esc), `/sessions`, `/continue`, `/exit`.
   - Sessions are shared with the app: a terminal session can be continued in the chat panel and the other way round.
   - Inside the app's terminal it uses the running app; elsewhere (ssh on a server) it runs on its own.
   - Decided (2026-11-29): the command is `bench`; a terminal session is saved and shows in the app's session list afterwards, not live in the chat panel.

12. **Debugging flows for existing RTL** (asked for on 2026-11-29; research in `docs/research/2026-11-29-rtl-debugging.md`). Two daily starters for any Verilog project, plus a debug skill and two small tools. The model reasons at each step; the workflow and tools give the structure (open models need it, per the research).
   - **Status 2026-11-30:** — **on hold** (owner, 2026-11-29); not started (no `trace_drivers` tool and no debug starters in the code); item 13 exposes `queryLibrary` and `libraryHints` for it
   - **Workflow A, "Debug: reproduce, then fix"** (a known symptom, e.g. "WINDOW_START off by 8 after a second ARM"):
     1. Scan: read the RTL around the symptom (repo map, the failing signal and its drivers).
     2. Reproduce: write a small directed testbench (`tb_skeleton` + `tb_checks`) for exactly that scenario.
     3. **Must fail first:** the reproducer must fail on the current RTL; if it passes it does not capture the bug and goes back to step 2.
     4. Localize: compact waveform window at the first failure (Z2 / `wave_window`), `trace_drivers` on the failing signal; before reading the wave, the model writes what the signal *should* be at that time.
     5. Fix: change the RTL until the reproducer passes **and** the existing testbenches still pass (their pass markers).
     6. Keep: the reproducer stays in `sim/` as a regression test.
     7. Only then the Vivado build and the board check (your step).
   - **Workflow B, "Output is wrong or zero: find where"** (unknown cause):
     1. Reproduce at system level: a testbench with your software's register sequence (from the PyRPL/C code or typed in), checking "output is not 0" (or a rough expected range).
     2. If simulation also fails: walk back from the output stage by stage (`wave_find` first non-zero time per stage, `trace_drivers`) to the first stage that stays wrong; then continue as Workflow A from step 4.
     3. If simulation is fine but the board is wrong: system checks — synthesis log digest (removed sequential elements, driverless nets, unconnected ports, utilization far below expected), block-design address map check, `ip_pins` on changed connections, clock/reset (MMCM locked, reset released); report the suspects.
     4. Board helper: list the stage-boundary signals the walk pointed at for `MARK_DEBUG`, check them with `list_debug_signals`, and warn when the log says one was optimized away (then ILA is your step).
   - **New tools:** `trace_drivers(signal, depth)` — which assignments drive a signal, from which signals, a few levels back (light Verilog parse / repo map); a command-step option "expect failure" so step 3 of Workflow A passes when the simulation fails.
   - **With item 13:** error library hints appear in both debug workflows as in every flow, and the **debug advisor** sub-agent (item 13) is used here (and in chat on request), not in design workflows.
   - **Debug skill:** the zero-output checklist (reset polarity, enable/valid never high, `tready` low, wrong register address or bit, BRAM port enable or read latency, width truncation, logic optimized away), "change one thing per round", and the "must fail first" rule.
   - Decided (2026-11-29): both workflows ship as daily starters but are **off by default**: they are not in your workflow list until you add them. The workflow dropdown gets an "Add a starter…" entry that lists the available starters with a one-line description each; you pick one and it is added to your list (removing it again only takes it off the list). Workflow B takes the register sequence from a file you name (CSV or text: address, value, in order) if you give one; otherwise the agent extracts it from the software you point to and shows it for you to confirm or edit first. The board helper proposes `MARK_DEBUG` attributes as a normal edit ("ask before edits" applies) and can remove them again with one command after debugging.

13. **Error library: known error → probable cause → fix** (asked for on 2026-11-29). Grows the hints that helped small models into a checked database, and later feeds a fine-tune.
   - **Status 2026-11-29 evening:** — **done** (merged e177b53; 40 entries in `library/errors/`: 12 confirmed built-in hints, 28 sourced seeds as candidates, which show only after a fresh run confirms them)
   - **Entries:** error pattern (message text or simulation symptom, tool), probable cause, fix, language/tool (Verilog/SystemVerilog, Vivado, xsim, Vitis, RFDC/RFSoC), the run or source that proved it, status (candidate / confirmed / rejected), date. Stored as plain files in the repo (one per entry), like the experience library in the earlier RFSoC board harness.
   - **Growing it:** from runs (a failed check followed by a passing one proposes a candidate: what the error was, what changed); from explanations by the big model or the cloud helper (item 10). A candidate becomes **confirmed only when the fix passes the check again** on a fresh run; rejected entries stay so nobody retries them. You can add, edit or delete entries by hand.
   - **Using it:** when a check fails, matching confirmed entries are added under the error, at most 2, short. **Every such hint says where it comes from**, for example: "Hint from the error library (a database of known error patterns and fixes collected from earlier runs; it may not apply to this design): …" so the model and you treat it as a suggestion, not a fact.
   - **Switch:** "Error library hints" in the gear Harness group, on/off; off = no library hints at all (the built-in compile hints are separate and unchanged). Collecting candidates has its own switch (default on), so you can keep collecting without showing hints.
   - **Later step, fine-tune from the library (Mac Studio):** confirmed entries plus passing repair traces from your runs become a training set for a LoRA adapter on a local model (MLX on the Mac). Only if the Mac runs show the model plateauing; measured against the same model without the adapter on VerilogEval dev and the office tasks.
   - Decided (2026-11-29): candidates from the cloud helper need your approval before they are stored; at most 2 hints per error; the built-in compile and simulation hints move into the library as its first entries (same behaviour, now one place).
   - **Seed list (decided):** a thorough starting list of known errors, causes and fixes, written from three sources, each entry marked with its source: a coding agent (from its own knowledge), a second coding agent and agy (each adds entries the others missed and reviews the others for wrong fixes). Coverage (no VHDL, owner 2026-11-29): Verilog/SystemVerilog compile and elaboration errors (Icarus, Verilator, xvlog, xelab), common simulation symptoms (x/z values, off-by-one cycle, stuck outputs, all zeros, reset polarity, blocking vs non-blocking, latches, width truncation, signed/unsigned), Vivado synthesis and implementation messages (critical warnings, multi-driven nets, removed logic, timing not met, CDC), block design messages (BD 5-235, BD 41-701, address map), Vitis/HLS build errors; **RFSoC**: RFDC clocking (reference clock, sample rate, PLL and decimation/interpolation limits, AXI-Stream clock = sample rate / samples per clock, multi-tile sync), RFDC driver and SDT issues (missing Device ID, `XRFdc_LookupConfig`, base address), CLK104 / LMK and LMX setup, ADC/DAC tile and block enable mismatches, MTS failures; seeded from `packs/rfsoc.json`, `tools/rfdc_explore` and the notes in the earlier RFSoC board harness (read-only). **PyRPL / DSP numerics**: saturation (values pinned at the max or min code), overflow and wrap-around (sudden sign flip), bit growth in adders, multipliers and filters, truncation vs rounding bias, sign extension and signed/unsigned mix, fixed-point Q-format mismatches between RTL and Python, DSP48 pipeline latency, PyRPL register scaling (gain, offset, setpoint units), IIR/PID integrator wind-up, ADC/DAC code range and offset; plus the most common PyRPL errors from its issue tracker and docs.
   - **Symptom detection (no error message):** numeric bugs often compile and simulate without any error. `csv_summary` and the wave tools flag symptoms that look up library entries the same way an error message does: a column stuck at its max or min code for many samples (saturation), a jump from near max to near min (wrap-around), an output always zero, a constant offset against the golden file, a one-sample shift.
   - **Where it runs (confirmed by the owner 2026-11-29; the advisor is not wanted in design workflows):** the library is **data used by every flow** through the hints, which cost almost nothing. A separate **debug advisor** sub-agent (searches the library, the project notes and the code, and returns a short diagnosis with sources, in its own context) is used in the **debug workflows of item 12** and on demand from chat (`ask_agent`), **not** in every flow, because each call is a full extra model run and slows normal work. Seeded entries start as **"seeded"** (not yet proven by a run); their hints say so ("from the seed list, not yet confirmed on your designs"); a seeded entry becomes confirmed the first time its fix passes a check in your runs.

A coding agent or agy builds each step from a short brief in its own worktree. The reviewer reviews it, runs every test, tries each feature in the app (with a real local model where it matters), and commits each change with why, what and how it was checked.

## To run on the servers later (only you can reach them)

1. **Compaction check per model,** after the characters ÷ 3 fix is committed:
   - First set `contextTokens` for each server in `config.local.json` on the server.
   - Then run:
     ```bash
     npx tsx scripts/check_compaction.ts -s mac-gptoss -f 0.85
     npx tsx scripts/check_compaction.ts -s mac-qwen -f 0.85
     npx tsx scripts/check_compaction.ts -s office -f 0.85
     ```
   - Each prints the real tokens against the estimate, whether the summary request fits, its time, and the summary.
   - Why: on Gemma 4 E4B (laptop, 2026-11-28) characters ÷ 4 was only 82 % of the real count for code, and the summary request failed at 85 %.
2. **Desktop app checks** (from the 2f review):
   - Build and run the Linux AppImage on the office server with `scripts/linux/setup.sh`, `build-desktop.sh` and `install-desktop-entry.sh` (steps in `docs/HOWTO.md` and `docs/usage.md`), and check that `.deb` and AppImage start.
   - Click **Browse…** and **File → Open Folder…** with the mouse.
   - Check the installed app's data folder (`~/.config/Agent Bench`: sessions, runs, `config.local.json`, edited agents).
3. **Phase 1 numbers:** `bash examples/eval/scripts/server_run.sh all raw` then `all harness` per model, then `node examples/eval/scripts/deck_numbers.mjs`.

## Open questions (one at a time, before each phase)

- Phase 5: the exact tasks in PyRPL and the RFSoC board base design, and where your PyRPL copy lives.
- The Mac Studio address and model IDs (you fill them in on the server).

## Easy to understand and change (all phases)

The code base must be easy for a new person to pick up, change and use.

- **No LangGraph or LangChain (decided 2026-11-28).** The app already has its own small workflow engine (`src/workflow.ts`: steps, if-fails loops, judge and raw steps) on pi-agent-core. LangGraph.js would add a large dependency and a second way to run agents, and its larger prompts and tool layers work against the "light for local models" goal. Revisit only if the engine needs something it cannot do, such as branching graphs, parallel branches or checkpoint and resume.
- **Docs for newcomers:**
  - `docs/ARCHITECTURE.md`: one diagram and a page on how a request flows (UI, server, engine, agent, tools, model).
  - A glossary of the terms (harness, agent, workflow, skill, judge, raw, dev and held-out).
  - "How to add a tool, a skill, a step type or a model server", each in a few steps.
- **Small modules with clear names,** a test beside each change, and short comments that say why.
- **UI rules:** the AntiSlopUI design rules (Bricolage Grotesque for display text, olive accent for developer tooling, SVG icons only, visible focus, reduced motion, checked contrast).
