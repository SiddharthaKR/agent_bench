# SystemVerilog notes (synthesizable, Icarus `-g2012`)

## Rules
- Declare ports as `logic`: `module m (input logic clk, output logic [3:0] q);`
- Clocked logic: `always_ff @(posedge clk)` with non-blocking `<=` only.
- Combinational logic: `always_comb` with blocking `=` only. Assign every output on every path (give defaults first) or you get a latch.
- Synchronous reset: only the clock in the sensitivity list, `if (rst)` first. Asynchronous reset: `@(posedge clk or posedge rst)`.
- Priority is the order of the `if / else if` chain. Match the spec order exactly.
- Drive each signal from one block only.
- Size constants: `4'd0`, `'0`, `q + 1'b1`. Vectors wrap on overflow by themselves.
- No `#` delays, no `initial` blocks, no `$display` or `$finish` in RTL (the check rejects the printing and finishing tasks).
- Module name, port names and widths must match the spec exactly. Keep one module per file, named like the module.

## Common errors and fixes
| Message | Fix |
|---------|-----|
| `syntax error` | Look at that line and the line before: missing `;`, `end`, `endmodule`, or a stray `,` after the last port. |
| `Unknown module type: X` | Module `X` is not in `rtl/`, or the name is spelled differently. |
| `port ``p'' is not a port of dut` | Port name does not match the spec and testbench. |
| `p is not a valid l-value` | Signal assigned in a block is declared `wire` or plain `output`; declare it `logic`. |
| `Unable to bind wire/reg/memory` | Signal is used but not declared, or misspelled. |
| `expects N bits, got M` / `Pruning`/`Padding` | Width mismatch; fix the declared width or size the constant. |
| `sorry: constant selects in always_* processes` | Move the bit select into an `assign` outside the block. |
| `always_comb process has no sensitivities` | The block reads no signals; use `assign`. |
| Output is `x` in simulation | Register never reset or assigned, or a signal has two drivers. |
| Value is one cycle late | Extra register stage: something that should be combinational is clocked, or the reverse. |
| Simulation hangs | Combinational loop or a zero-delay loop. |
