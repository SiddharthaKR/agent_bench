---
name: vivado-batch
description: Running Vivado in batch Tcl mode, exporting block designs with write_bd_tcl, and reading timing/utilization reports.
always: false
---
Drive Vivado non-interactively with `vivado -mode batch -source <script.tcl> -notrace`.

## Project vs Non-Project Mode
- Project mode: `open_project`, `launch_runs synth_1`, `wait_on_run synth_1`, `launch_runs impl_1 -to_step write_bitstream`, `wait_on_run impl_1` (add `-jobs 4`).
- Non-project mode: read sources by language, then `read_xdc`, `synth_design -top <top> -part <part>`, `opt_design`, `place_design`, `route_design`, `write_bitstream`.
  - `.sv`: `read_verilog -sv <files>`. Without `-sv`, SystemVerilog syntax fails.
  - `.v`: `read_verilog <files>`. `.vhd`: `read_vhdl <files>` (there is no read_sv).
  - `.vh` / `.svh` are not read; pass folders via `synth_design -include_dirs {<dirs>}`.

## Block Designs in Git
- `open_bd_design [get_files <name>.bd]`, `validate_bd_design`, then export.
- Export with `write_bd_tcl -force bd/<name>.tcl` so changes are reviewable in git.

## Reports and Timing
- Write reports to `reports/`: `report_timing_summary -file reports/timing_summary.rpt`, `report_utilization -file ...`.
- In `timing_summary.rpt`, check WNS and TNS under Design Timing Summary. Negative WNS means setup failed: fix the critical path before the bitstream.

## Project Build Tools
- If the project gives tools named after its commands (for example `synthesis`, `implementation`), use them instead of your own Vivado script. They take no arguments. Run them in order, after simulation passes.
- Fix each error or critical warning in the RTL or constraints you own. For negative WNS, shorten the failing path: add a register stage only where the spec allows the latency, delaying matching valid signals equally.
- Never edit check scripts, their Tcl, or reports to pass a build.

## vivado_build
- Use it when there are no project build tools. Give top, part, sources (and xdc); the harness writes the Tcl.
- Stages: synth (default) synthesizes and reports utilization and timing. impl adds opt, place, route and route, timing, utilization and DRC reports. bitstream adds a timing gate (setup WNS, hold WHS and unrouted nets all clean), then writes the bitstream.
- bitstream needs an xdc with clocks and pins. Without clocks, timing is unchecked and the result says so.
- Negative WNS or WHS means timing failed: fix the path, run again.
- Then use vivado_report: kind summary first, then timing, paths, clocks, utilization, power or drc. It names the stage that makes a missing report.
