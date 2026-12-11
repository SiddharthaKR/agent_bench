---
name: vivado-batch
description: Running Vivado in batch Tcl mode, exporting block designs with write_bd_tcl, and reading timing/utilization reports.
always: false
---
Always drive Vivado non-interactively with `vivado -mode batch -source <script.tcl> -notrace`.

## Project vs Non-Project Mode
- Project mode: `create_project` / `open_project`, `launch_runs synth_1 -jobs 4`, `wait_on_run synth_1`, `launch_runs impl_1 -to_step write_bitstream -jobs 4`, `wait_on_run impl_1`.
- Non-project mode: read sources by language, then `read_xdc`, `synth_design -top <top> -part <part>`, `opt_design`, `place_design`, `route_design`, `write_bitstream`.
  - `.sv` files: `read_verilog -sv <files>`. Without `-sv`, Vivado parses them as plain Verilog and SystemVerilog syntax fails.
  - `.v` files: `read_verilog <files>` (no `-sv`).
  - `.vhd` files: `read_vhdl <files>`. There is no read_sv command.
  - `.vh` / `.svh` headers are not read; pass their folders with `synth_design -include_dirs {<dirs>}`.

## Block Designs in Git
- Open the BD with `open_bd_design [get_files <name>.bd]`.
- Run `validate_bd_design` before synthesis or export.
- Export to text with `write_bd_tcl -force bd/<name>.tcl` so block design changes stay reviewable in git.

## Reports and Timing
- Write reports explicitly to `reports/`: `report_timing_summary -file reports/timing_summary.rpt` and `report_utilization -file reports/utilization.rpt`.
- In `timing_summary.rpt`, check WNS (Worst Negative Slack) and TNS (Total Negative Slack) under Design Timing Summary. Any negative WNS means setup timing failed; fix the critical path or pipeline before generating a bitstream.

## Project Build Tools
- When the project gives you tools named after its commands (for example `synthesis` and `implementation`), use them instead of writing your own Vivado script. They take no arguments and run the project's own checks.
- Run them in order, only after simulation passes: simulation, then synthesis, then implementation.
- Read the summary they return. Fix the RTL or the constraints the task owns for each error or critical warning. For negative WNS, shorten the failing path: add a register stage only where the spec allows the extra latency, and delay matching valid signals by the same number of cycles.
- Never edit the check scripts, the Tcl they call, or reports to make a build pass.

## vivado_build
- Use vivado_build when the folder has no project build tools. Give top, part, sources (and xdc). The harness writes the Tcl; you cannot change it.
- Stages: synth (default) reads, synthesizes and reports utilization and timing. impl adds opt, place, route and the route, timing, utilization and DRC reports. bitstream adds a timing gate (setup WNS, hold WHS and unrouted nets must all be clean) and then writes the bitstream.
- stage bitstream needs an xdc with clocks and pin locations. Without clocks, timing is unchecked and the result says so.
- Read WNS and WHS in the result. A negative value means timing failed: fix the path, then run again.
- Use vivado_report after a build: kind summary first, then timing, paths, clocks, utilization, power or drc. It reads the report files vivado_build wrote and says which stage produces a missing one.
