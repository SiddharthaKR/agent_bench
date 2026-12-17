---
name: xdc-timing-closure
description: Write clock and I/O constraints, read timing reports, and close timing on fast fabric clocks without weakening constraints.
always: false
---
## Constraints
- Each clock entering on a pin gets `create_clock` with its real period, such as `create_clock -period 3.255 -name clk_pl [get_ports clk_pl_p]`. MMCM/PLL outputs and IP-constrained clocks are derived; do not create them again. Check with `report_clocks`.
- Use `set_clock_groups -asynchronous` only when every crossing between the groups goes through a synchronizer or asynchronous FIFO. Never use it to hide failing paths between related clocks.
- For a crossing bus (gray code, handshake data) use `set_max_delay -datapath_only <destination period>`, not `set_false_path`.
- External device ports need `set_input_delay`/`set_output_delay` against their clock, plus `PACKAGE_PIN` and `IOSTANDARD`.
- Do not edit XDC files generated for IP or block designs.

## Reading results
- In `report_timing_summary`, setup WNS and hold WHS must be 0 or more. Read "Check Timing" first: unconstrained endpoints or missing clocks make a clean summary meaningless.
- `report_clock_interaction` shows timed, unsafe and untimed clock pairs; `report_cdc` lists unsynchronized crossings; `report_methodology` flags constraint problems.
- The project's timing report tool, if present, writes `reports/timing_paths.json` with the worst paths.

## Fixing setup failures
- Read the worst path: endpoints, logic levels, logic versus routing delay, clock skew.
- Many logic levels: add a register stage (load `pipelining`) and delay valid and sideband signals by the same amount.
- High fanout: duplicate the driver or set `MAX_FANOUT`. Global resets are a common cause; prefer local synchronous resets.
- DSP and block RAM: register inputs and outputs in RTL to use their internal registers.
- Wide adders and comparators: split into registered steps.
- Fix the RTL first; then try `phys_opt_design` or a performance strategy.
- Hold failures usually mean a clock problem (skew between domains, wrong constraint). Check clocks before adding delay.

## Never
Do not loosen a clock period, add false or multicycle paths to pass, or edit reports. Use a multicycle path only when the RTL guarantees it (a clock enable every N cycles), with `-setup N` and `-hold N-1`.
