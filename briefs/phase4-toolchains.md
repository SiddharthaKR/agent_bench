# Phase 4: project commands, your commands as agent tools, repo map

You work alone; nobody can answer questions. Read `briefs/common.md` (follow its "Test first (TDD)" section), `docs/plan-big-models.md` (Phase 4), `web/src/work/problems.ts`, `src/tools/exec.ts` (`spawnShell`, `killTree`), `src/session.ts` and `web/src/work/BottomPanel.tsx`. The approved mock-up is the "Phase 4: your toolchains" screen: buttons with last results on the left, the repo map below them, Problems in the middle, and the agent using commands as tools on the right. Smallest complete change; no new dependencies. When a choice is not settled here, take the smaller option and list it under "Choices I made" in `docs/rounds/2026-11-28-phase4.md` (write it as you go). Do not commit. Do not touch `config.local.json`.

**The owner's servers have Vivado and the Vitis tools only, no Yosys.** Examples and parsers target:
- the Vivado simulator (`xvlog`, `xelab`, `xsim`)
- `vivado -mode batch -source x.tcl`
- Vitis HLS (`vitis_hls -f x.tcl` or `vitis-run --mode hls`)
- Icarus and Verilator keep working for whoever has them

Every failure case below needs a test.

## 1. `project.json` and project command buttons

- An optional `project.json` in the project root:
  `{ "commands": { "<name>": { "run": "<shell command>", "label": "Sim", "seconds": 600 } }, "agentTools": ["<name>", …] }`.
  The shorthand `"<name>": "<command>"` is allowed too.
- **Validation:**
  - names match `^[a-z][a-z0-9_-]{0,31}$`
  - `seconds` defaults to 600 and is capped at 7200
  - a broken file shows one clear error in the UI and nothing runs
- **UI:**
  - a "Project commands" section at the top of the file-tree column, with a button per command and its last result (pass, fail, warnings, running, or not run)
  - clicking a button runs the command in the Terminal panel (reuse the 2b terminal route and `killTree` for Stop)
  - **+ Add command** opens a small form that writes `project.json`
  - with no `project.json`, the section offers to create one with **commented examples** for Vivado and Vitis, from the next section
- **Example template** (written only when the user asks):
  - `sim`: `xvlog -sv ip/*.sv tb/*.sv && xelab -debug typical tb_top -s top_sim && xsim top_sim -runall`
  - `synth`: `vivado -mode batch -source scripts/synth.tcl`
  - `timing`: `vivado -mode batch -source check_timing.tcl`
  - `hls`: `vitis_hls -f scripts/hls.tcl`
- Tests first:
  - parsing both forms
  - bad names, a missing `run`, the seconds cap, a broken JSON
  - the template file is valid
  - the last-result state machine

## 2. Your commands as agent tools

- Each command listed in `agentTools` becomes a tool for **interactive sessions** in that project. The tool name is the command name; its description is `"Runs the project's <label> command: <run>."`; it has no arguments, so the model cannot change the command.
- The tool runs in the project folder with the command's `seconds` limit (Stop and `killTree` work), and returns:
  - the exit code
  - the last 80 lines of output
  - parsed problems (item 3), at most 10, each with its existing one-line hint when one matches
- It shows as a normal step in the feed and counts as a **check** in the walkthrough (2e), so Propose a skill (Phase 3) works on it.
- Plan mode never gets these tools. Workflow and VerilogEval runs are unchanged.
- Commands not in `agentTools` (say, a 40-minute Vivado build) stay buttons only.
- Tests first:
  - only `agentTools` become tools
  - no arguments are accepted
  - output trimmed to 80 lines
  - the time limit kills the whole process tree (a child that sleeps)
  - plan mode excludes them
  - the walkthrough lists them as checks
  - a missing `project.json` adds no tools

## 3. Problems from Vivado and Vitis output

Extend `web/src/work/problems.ts` (and use the same parser on the server for item 2; move it to a shared place if needed). Tests first, from real line shapes:
- Vivado simulator:
  - `ERROR: [VRFC 10-2989] 'foo' is not declared [C:/p/ip/a.sv:12]`
  - `WARNING: [VRFC 10-3091] actual bit length 8 differs from formal bit length 4 for port 'x' [ip/top.sv:40]`
- Elaboration: `ERROR: [XSIM 43-3322] Static elaboration of top level Verilog design unit(s) in library work failed.`, with no file, kept as an error row.
- Vivado synthesis and implementation:
  - `ERROR: [Synth 8-439] module 'x' not found [ip/top.sv:10]`
  - `CRITICAL WARNING: [Constraints 18-619] ...`
  - `WARNING: [Synth 8-7129] Port y in module z is either unconnected or has no load`
- Timing summary: a line with `WNS` and a negative value, e.g. from `report_timing_summary`, becomes an error row "timing: WNS -0.210 ns". A positive WNS is no problem.
- Vitis HLS: `ERROR: [HLS 207-3776] use of undeclared identifier 'x' (src/conv.cpp:12:5)` and `WARNING: [HLS 214-...]`.
- Anything else stays as today.

## 4. Repo map

- A tool `repo_map` (sessions; on by default for the FPGA agent) and a **Repo map** section in the file-tree column.
- Built by code, without tree-sitter. For each source file:
  - Verilog and SystemVerilog: module names with their port names, and the modules they instantiate
  - VHDL: entity names and ports
  - Tcl: the first comment line and the procs
  - C and C++: function names
  - Python: def and class names
- Other files are listed by name only. It skips `node_modules`, `.git`, `runs`, `dist`, `.Xil`, `*.cache`, `*.runs` and `*.sim` (Vivado output).
- **Budget:** at most 1500 tokens (characters / 3, `CHARS_PER_TOKEN` in `src/context.ts`). Files the user or agent touched recently come first, then by folder. The rest are counted ("… 214 more files").
- It is built when asked and cached until files change (by modification time).
- Tests first:
  - Verilog with ports and an instance
  - a VHDL entity
  - Tcl procs
  - skipped Vivado folders
  - the budget is never exceeded
  - order puts recent files first

## Checks

`npx.cmd tsc --noEmit` (root and `web/`), `npx.cmd vitest run` with `C:/iverilog/bin` on PATH (2 quality tests fail on this PC from its local config before your change; say if anything else fails), `npm.cmd run web:build`. Report the counts, each new test and that you saw it fail first, and confirm the existing agent, session, workflow and VerilogEval tests pass unchanged. Vivado is not installed on this PC's PATH: test the parsers with recorded lines and the tools with small fake commands.
