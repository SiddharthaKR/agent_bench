---
name: vivado-batch
description: Running Vivado in batch Tcl mode, exporting block designs with write_bd_tcl, and reading timing/utilization reports.
always: false
---
Run `vivado -mode batch -source <script.tcl> -notrace`.

## Project vs Non-Project Mode
- Project mode: `open_project`, `launch_runs synth_1`, `wait_on_run synth_1`, `launch_runs impl_1 -to_step write_bitstream -jobs 4`, `wait_on_run impl_1`.
- Non-project mode: read sources by language, then `read_xdc`, `synth_design -top <top> -part <part>`, `opt_design`, `place_design`, `route_design`, `write_bitstream`.
  - `.sv`: `read_verilog -sv` (no read_sv). `.v`: `read_verilog`. `.vhd`: `read_vhdl`.
  - `.vh` / `.svh` are not read; pass folders via `synth_design -include_dirs {<dirs>}`.

## Block Designs in Git
- `open_bd_design [get_files <name>.bd]`, `validate_bd_design`, then `write_bd_tcl -force bd/<name>.tcl` so changes are reviewable in git.

## Reports and Timing
- `report_timing_summary -file reports/timing_summary.rpt`, `report_utilization -file ...`.
- Design Timing Summary in `timing_summary.rpt` is a table, not `name: value`: `WNS(ns)  TNS(ns) ... WHS(ns) ...`, dashes, one row of values (WNS 1st, WHS 5th). WNS < 0: setup failed. Met prints `All user specified timing constraints are met.`; NA: unconstrained, unchecked, not met.
- In Tcl: the first line with `[string match {WNS(ns)*} [string trim $line]]` (per-clock rows start with a clock), skip only `^[-\s]+$` (values may start with `-`), `set v [regexp -all -inline {\S+} $next]`; WNS `[lindex $v 0]`, WHS `[lindex $v 4]`.

## Project Build Tools
- If the project gives tools named after its commands (`synthesis`, `implementation`), use them, not your own script: no arguments, in order, after simulation passes.
- Fix each error or critical warning in the RTL or constraints you own. For negative WNS, shorten the failing path: add a register stage only where the spec allows the latency, delaying matching valid signals equally.
- Never edit check scripts, their Tcl, or reports to pass a build.

## vivado_build
- When there are no project build tools: give top, part, sources (and xdc); the harness writes the Tcl.
- Stages: synth (default) reports utilization and timing; impl adds opt, place, route and timing, utilization and DRC reports; bitstream adds a timing gate (WNS, WHS, unrouted nets clean), then writes it.
- bitstream needs an xdc with clocks and pins; without clocks timing is unchecked. Negative WNS or WHS: fix the path, run again.
- Then vivado_report: kind summary first, then timing, paths, clocks, utilization, power or drc.
