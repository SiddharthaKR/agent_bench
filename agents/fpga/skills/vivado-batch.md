---
name: vivado-batch
description: Running Vivado in batch Tcl mode, exporting block designs with write_bd_tcl, and reading timing/utilization reports.
always: false
---
Always drive Vivado non-interactively with `vivado -mode batch -source <script.tcl> -notrace`.

## Project vs Non-Project Mode
- Project mode: `create_project` / `open_project`, `launch_runs synth_1 -jobs 4`, `wait_on_run synth_1`, `launch_runs impl_1 -to_step write_bitstream -jobs 4`, `wait_on_run impl_1`.
- Non-project mode: `read_verilog` / `read_sv` / `read_xdc`, `synth_design -top <top> -part <part>`, `opt_design`, `place_design`, `route_design`, `write_bitstream`.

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
