# Build with Vivado from Tcl: synthesis, implementation, bitstream

Use this when: you need to synthesize, implement or write a bitstream from a script, or read timing (WNS, WHS) and utilization.

日本語キーワード: 合成, 配置配線, ビットストリーム, タイミング, 使用率, ビルド

## Project mode (a project .xpr exists)

```tcl
open_project path/to/project.xpr
# block design outputs, if the design has one
generate_target all [get_files design_1.bd]
reset_run synth_1
launch_runs synth_1 -jobs 4
wait_on_run synth_1
launch_runs impl_1 -to_step write_bitstream -jobs 4
wait_on_run impl_1
open_run impl_1
report_timing_summary -file timing.rpt
report_utilization -file util.rpt
```
Run it with: `vivado -mode batch -source build.tcl -log build.log -journal build.jou`.
The bitstream is written to `project.runs/impl_1/<top>.bit`.

## Did the run succeed?

- `get_property STATUS [get_runs synth_1]` should say "synth_design Complete!".
- `get_property PROGRESS [get_runs impl_1]` should be "100%".
- Read the log for `ERROR:` lines. A script error can still give exit code 0.

## How do I read timing?

| Value | Meaning | Good when |
|---|---|---|
| WNS (worst negative slack, setup) | margin of the slowest path | ≥ 0 |
| TNS (total negative slack) | sum of all failing setup slack | = 0 |
| WHS (worst hold slack) | margin for hold | ≥ 0 |
| THS (total hold slack) | sum of failing hold slack | = 0 |

"All user specified timing constraints are met" in the report means it passed. A negative WNS means the design will not run reliably at that clock. Fix the slowest path (add a register stage, reduce logic) or lower the clock.

## How do I read utilization?

`report_utilization` lists LUTs, registers (FF), BRAM, URAM, DSP and their percent of the device. Above about 80% LUTs, timing gets hard.

## Export hardware for software (Vitis)

```tcl
write_hw_platform -fixed -include_bit -force design_1.xsa
```
See vitis-application-basics.md.

## Licence

Synthesis and implementation for many devices need a valid licence. If Vivado reports a licence error, stop and tell the user. Editing the block design and simulation do not need it.

## Useful extra commands

- `report_clocks` — clocks and their periods.
- `report_cdc` — clock domain crossings.
- `report_drc` — design rule checks before bitstream.
- `report_methodology` — common design problems.
