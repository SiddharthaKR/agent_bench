# Create a new Verilog module and add it to Vivado

Use this when: the user asks to create a new module, add RTL to a project, or put your own Verilog block into a block design.

日本語キーワード: 新しいモジュール, モジュールの作成, RTL の追加, Verilog

## Steps

1. Create one file per module, named like the module: `rtl/my_filter.v` holds `module my_filter`.
2. Write the module (template below). Keep ports explicit, one per line, with a direction and width.
3. Add the file to the Vivado project:
   ```tcl
   add_files -norecurse rtl/my_filter.v
   update_compile_order -fileset sources_1
   ```
4. Simulate it with a small testbench before using it (Agent Bench: compile, then run_sim).
5. To use it in a block design, add it as a module reference:
   ```tcl
   create_bd_cell -type module -reference my_filter my_filter_0
   ```
   Then connect its pins with `connect_bd_net` / `connect_bd_intf_net`.

## Module template

```verilog
`timescale 1ns / 1ps
// my_filter: one-line description of what it does.
module my_filter #(
  parameter integer DATA_W = 16           // sample width
) (
  input  wire              clk,
  input  wire              rst_n,          // active-low, synchronous
  input  wire [DATA_W-1:0] in_data,
  input  wire              in_valid,
  output reg  [DATA_W-1:0] out_data,
  output reg               out_valid
);
  always @(posedge clk) begin
    if (!rst_n) begin
      out_data  <= {DATA_W{1'b0}};
      out_valid <= 1'b0;
    end else begin
      out_valid <= in_valid;
      if (in_valid) out_data <= in_data;   // replace with the real function
    end
  end
endmodule
```

## Good practice

- Registers: use non-blocking `<=` in clocked blocks; blocking `=` only in combinational `always @(*)`.
- Every `if` in combinational logic needs an `else` (or a default) to avoid latches.
- One clock per module when possible. Signals from another clock need a synchronizer (see timing-constraints-and-cdc.md).
- Give widths on every constant (`16'd0`, not `0`) when width matters.
- Use `localparam` for fixed values, `parameter` for values the user may change.

## Make Vivado see AXI-Stream ports as one interface

Port names ending in `_tdata`, `_tvalid`, `_tready` with a common prefix (for example `s_axis_tdata`) are usually grouped automatically. To be explicit, add attributes:

```verilog
(* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 s_axis TDATA" *)  input  wire [15:0] s_axis_tdata,
(* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 s_axis TVALID" *) input  wire        s_axis_tvalid,
(* X_INTERFACE_INFO = "xilinx.com:interface:axis:1.0 s_axis TREADY" *) output wire        s_axis_tready,
```
And name the clock pin with its interfaces: `(* X_INTERFACE_PARAMETER = "ASSOCIATED_BUSIF s_axis:m_axis, ASSOCIATED_RESET rst_n" *) input wire clk,`

## After editing a module that is in a block design

Vivado shows "module reference out of date". Refresh it: right-click → Refresh Changed Modules, or `update_module_reference [get_ips <ip_name>]`.
