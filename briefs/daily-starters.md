# Daily-work starters: ZCU208 reference updates, new/updated Vivado and Vitis projects, PyRPL

You work alone; nobody can answer questions. Read `briefs/common.md` (TDD section), `docs/plan-big-models.md` (Phases 4 and 4c), `src/project.ts`, `src/command-presets.ts`, `src/tbgen.ts`, `agents/fpga/` (agent.json and skills/), `workflows/` (the JSON format) and `src/workflow.ts`. Read the owner's real projects to write accurate content, **read-only**:
- ZCU208 base design: `C:/Users/siddh/Documents/Personal/Study/ZCU208/RFSoC-PYNQ/boards/ZCU208/base` (`base.tcl`, `build_bitstream.tcl`, `check_timing.tcl`, `makefile`)
- PyRPL FPGA: `C:/Users/siddh/Documents/Personal/DUMP/fpga_agent_ws/pyrpl/pyrpl/fpga` (`rtl/`, and the Python side in `../` for the register access)

Notes go in `docs/rounds/2026-11-28-starters.md`. Do not commit. Do not touch `config.local.json` or `workflows/workflow-1.json`.

**What this is:** the owner's daily work is:
1. updating a reference ZCU208 project
2. creating a new project
3. working on the PyRPL GitHub repo
4. Vitis projects, new or updated
5. Vivado projects, new or updated

These starters are **core** features, not evaluation.

**Rules:**
- **No new dependencies.** Vivado and Vitis are only on the servers, so everything here writes files and commands. Tests use Icarus where they need a simulator, and never call Vivado.
- **Another builder is moving evaluation code into `examples/eval/` at the same time.** Do not edit eval files: `scripts/server_run.sh`, `scripts/deck_numbers.mjs`, `scripts/verilog_eval_*`, `scripts/bench`, `scripts/report`, `scripts/perf`, `src/eval-run.ts`, `src/bench`, `src/report`, `src/project-tasks.ts` and `tasks/`.
- Put new code in `src/starters/`, `agents/fpga/skills/`, `workflows/` and `web/src/starters/`. Keep edits to existing files to the few lines needed to register things.

## 1. Starters: `src/starters/` and a "New project / Set up this project" dialog

A starter writes files into a folder, **never overwriting an existing file**. It lists what it would write, and the user confirms. Starters:

- **`vivado-new`:** asks for a name, a part or board preset, a top module and the language (Verilog/SV/VHDL). Presets: ZCU208 = `xczu48dr-ffvg1517-2-e` (check the part in `base.tcl`), plus "custom part". It writes:
  - `src/<top>.sv`: a skeleton with clk/rst
  - `tb/tb_<top>.sv`: from `src/tbgen.ts`, with the VCD dump
  - `constraints/<top>.xdc`: a clock constraint with a TODO
  - `scripts/create_project.tcl`: `create_project`, `add_files`, `set_property part`, `top`
  - `scripts/build.tcl`: synth, impl, `write_bitstream`, `report_timing_summary` and `report_utilization` to `reports/`
  - `project.json`: `sim` (xvlog/xelab/xsim, and Icarus as `sim_icarus`), `synth`, `impl`, `timing`, `bitstream`; `agentTools: ["sim", "sim_icarus"]`
  - `AGENTS.md`: the part, the top module, how to build and the conventions
  - `.gitignore`: Vivado outputs (`.Xil`, `*.runs`, `*.cache`, `*.sim`, `*.jou`, `*.log`, `reports/`)
- **`vivado-existing`:** detects an `.xpr` or project Tcl in the folder and writes only what is missing:
  - `project.json` with batch commands for that project (open the `.xpr` → `launch_runs`, or source its Tcl)
  - `scripts/export_bd.tcl`, which writes `write_bd_tcl` for every BD, so the BD lives as text in git
  - `AGENTS.md`, filled from what it found: part, top, BDs, IP list (parsed from the `.xpr` XML or the Tcl)
  - `.gitignore`
- **`zcu208-ref`:** for the RFSoC-PYNQ ZCU208 base design, or a copy of it. It writes:
  - `project.json` with the real flow found in `makefile`, `build_bitstream.tcl` and `check_timing.tcl` (for example `vivado -mode batch -source build_bitstream.tcl`, the timing check, the XSA/hwh export, and the bd picture through the `bd_image` preset)
  - `AGENTS.md` describing this design: the block design in `base.tcl`, the main IPs (RFDC, DMA, interrupt controller, clocking), the address map, where to add a new IP (a free address range found from `base.tcl`), and that the bitstream/hwh pair goes to the board for PYNQ
- **`vitis-hls-new`:** name, top function, part (presets as above), clock period. It writes:
  - `src/<top>.cpp` and `.h` with an `#pragma HLS INTERFACE` skeleton (`s_axilite` control, `m_axi` or `axis` by choice)
  - `tb/tb_<top>.cpp` with a golden check that returns non-zero on failure
  - `scripts/hls.tcl` (`open_project`, `set_top`, `add_files`, `-tb`, `open_solution`, `set_part`, `create_clock`, `csim_design`, `csynth_design`, `cosim_design`, `export_design -format ip_catalog`)
  - for Vitis unified (2023.2+), also `hls_config.cfg` for `vitis-run --mode hls`
  - `project.json`: `csim`, `csynth`, `cosim`, `export` (both flows, and the label says which); `agentTools: ["csim"]`
  - `AGENTS.md`
- **`vitis-app`:** a bare-metal or Linux application on an XSA. Asks for the XSA path, the processor (`psu_cortexa53_0` / `psu_cortexr5_0`) and the OS. It writes:
  - `scripts/create_platform_app.py` for the Vitis unified Python API (`vitis -s`), or the classic `xsct` Tcl as an option
  - `src/main.c` with a hello-world plus an AXI register read/write example using the `xparameters.h` base address
  - `project.json`: `platform`, `build` and `clean` commands
  - `AGENTS.md`
- **`pyrpl`:** for a PyRPL clone. It writes:
  - `project.json`: `sim` (Icarus over the chosen module and its testbench) and `lint` (Icarus `-g2012 -Wall` over `rtl/*.v`); the full FPGA build stays a button-only command that runs the repo's own build script if found
  - `AGENTS.md`: the PyRPL FPGA structure (`red_pitaya_*` modules, the sys-bus/register map and how the Python side in `pyrpl/` reads registers), and the rule that a new register needs the RTL, the address map and the Python attribute changed together
- **UI:**
  - In the file-tree column, **"Set up this project"** appears when a folder has no `project.json`. It suggests the starter that fits what it detects (`.xpr` → vivado-existing; `base.tcl` with an RFDC → zcu208-ref; `pyrpl/fpga` → pyrpl; `*.cpp` with `#pragma HLS` → vitis-hls), and the others are one click away.
  - **"New project"** on the start screen asks for the folder and the starter.
- Routes: `GET /api/starters?folder=` returns the detected suggestion and the list. `POST /api/starters/apply` with `{ folder, starter, answers, dryRun }` returns the file list; without `dryRun` it writes.

## 2. Skills (core, for the FPGA agent): `agents/fpga/skills/`

Short, factual and correct; read the real files to check every claim:
- `zcu208-base-design.md`: the base design's structure and safe ways to add IP or ports and keep the address map consistent.
- `vivado-batch.md`: running Vivado non-project/project mode from Tcl; `write_bd_tcl`, `validate_bd_design`, `report_*` to files; reading timing (WNS/TNS).
- `vitis-hls.md`: interface pragmas, `PIPELINE`/`UNROLL`/`ARRAY_PARTITION`, reading the csynth report (latency, II, resources), cosim pass/fail.
- `vitis-app.md`: the platform from an XSA, `xparameters.h`, `Xil_In32`/`Xil_Out32`, the unified Python API vs xsct.
- `pyrpl-fpga.md`: the module structure, the register map and the Python side, and how to add a register end to end.

They are loaded on demand (`always: false`), with descriptions that make the agent pick them for these tasks.

## 3. Workflows (core, starting points): `workflows/`

All use project commands (`project.json`), so they work in the starter-made projects:
- `vivado-feature.json`: agent writes or changes RTL → agent writes or updates the testbench → `sim` (onFail → back to RTL with the sim text) → `synth` → `timing` (a negative WNS → back to RTL with the timing report).
- `zcu208-update.json`: agent edits the BD Tcl and HDL → `validate_bd` → `build` → `timing` → `xsa` → `bd_image`.
- `hls-kernel.json`: agent writes or changes the kernel → `csim` (onFail → kernel) → `csynth` → `cosim` → `export`.
- `pyrpl-change.json`: agent changes RTL plus the register map plus the Python attribute → `lint` → `sim` (onFail → agent) → a git step that shows the diff (no commit; the user commits).
- `vitis-app.json`: agent writes or changes `main.c` → `build` (onFail → agent).

Long Vivado/Vitis steps keep their own `seconds` (up to 7200). Each workflow has a description saying what it is for.

## 4. Tests first

- Each starter writes the expected files from fixture answers, never overwrites, and the dry run lists without writing.
- The generated Verilog skeleton and testbench compile together with Icarus; the generated HLS testbench is valid C++ (compile it with `g++ -fsyntax-only` if g++ is on PATH, otherwise skip with a message).
- Every generated `project.json` passes `parseProjectConfig`; every new workflow passes `validateWorkflow`.
- **Detection:**
  - a fixture `.xpr` → vivado-existing, and the part, top and BD names are parsed from it
  - a copy of the ZCU208 `base.tcl` header lines → zcu208-ref, with a free address range found
  - a fixture `pyrpl/fpga/rtl` → pyrpl
  - `#pragma HLS` → vitis-hls
- The skills load (front matter is valid) and the FPGA agent can see them.
- The routes: suggestion, dry run, apply, and a path outside the folder refused.

## Checks

- `npm.cmd install` first (this is a fresh worktree).
- `npx.cmd tsc --noEmit` (root and `web/`).
- `npx.cmd vitest run` with `C:/iverilog/bin` on PATH. The process-tree kill test can flake under load; say if anything else fails.
- `npm.cmd run web:build`.
- **Real use on this PC:**
  - apply `vivado-new` in a temp folder, then run its `sim_icarus` command
  - run detection on the real ZCU208 base folder and the real PyRPL folder, **dry run only**, and paste the suggestion and the file list
