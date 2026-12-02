---
name: debugging
description: Load when existing RTL compiles but behaves incorrectly, a regression fails, or simulation and hardware disagree.
always: false
---
Reproduce before editing. The reproducer must fail on the unmodified RTL; if it passes, improve the reproducer instead of changing the design. Never call a repair verified until the original reproduction and the configured regressions pass.

Classify the failure first: compile, testbench, functional/latency, reset or unknown value, protocol, synthesis, or timing. Decide whether the design or the testbench contradicts the specification. Make one coherent change per round so its effect is measurable.

For a functional failure, find the first bad output and cycle. Before reading internal waveform values, predict the expected value and timing for the next upstream stage. Inspect only a compact window with `wave_window` or locate the relevant time with `wave_find`; then use `trace_drivers` to walk backward through recognized assignments. Treat its parser as best effort and read the cited RTL around unresolved or complex logic.

Check these common causes explicitly:

- reset polarity, synchronous/asynchronous behavior, release and the first transaction after reset;
- enable, valid, ready and side-band alignment through every pipeline stage;
- wrong register address, bit field or sign extension;
- BRAM enable and synchronous read latency;
- width truncation, signedness, fixed-point scaling, rounding, saturation and overflow;
- FSM default/terminal transitions and conditions that never become true;
- synthesis removing logic or a signal that is never observably used.

For AXI, do not infer a transfer from `valid` alone: a transfer occurs only on `valid && ready`. Keep payload and side-band fields stable while stalled. For AXI4-Lite, check independent address/data handshakes and response completion.

If simulation passes but hardware fails, inspect clocks, resets, address maps, changed IP pins and synthesis/implementation logs before adding probes. Propose `(* MARK_DEBUG = "TRUE" *)` only through an ordinary reviewed RTL edit, name the stage-boundary control signals to preserve, and explain that the attribute can affect implementation. Remove temporary attributes after ILA work. Never claim a marked signal is probeable until the design is rebuilt and the resulting logs or netlist confirm it.
