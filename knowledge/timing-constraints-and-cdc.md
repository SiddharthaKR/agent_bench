# Timing constraints (XDC) and clock domain crossing (CDC)

Use this when: you write an XDC file, see timing failures between clocks, or move a signal from one clock to another.

日本語キーワード: タイミング制約, XDC, クロックドメインクロッシング, 同期化

## Define clocks

```tcl
# a clock entering on a pin: 125 MHz = 8 ns period
create_clock -name sys_clk -period 8.000 [get_ports sys_clk_p]
```
Clocks made by a Clocking Wizard (MMCM/PLL) or by IP are created automatically. Check with `report_clocks`.

## Pins

```tcl
set_property PACKAGE_PIN AB12 [get_ports led0]
set_property IOSTANDARD LVCMOS18 [get_ports led0]
```
Use the board's master XDC file for the right pin names and voltages.

## I/O timing (only for synchronous external interfaces)

```tcl
set_input_delay  -clock sys_clk 2.0 [get_ports data_in]
set_output_delay -clock sys_clk 1.5 [get_ports data_out]
```

## Clocks that are not related

When two clocks come from different sources, tell Vivado not to time paths between them, and use synchronizers in the RTL:
```tcl
set_clock_groups -asynchronous -group [get_clocks clk_a] -group [get_clocks clk_b]
```

## How do I move a signal to another clock? (CDC)

| What crosses | Use |
|---|---|
| One slow control bit (level) | Two-flop synchronizer with `ASYNC_REG` |
| A single pulse | Toggle on the source side, synchronize, detect the edge |
| A multi-bit value that changes rarely | Handshake (req/ack), or Gray code for counters |
| A data stream | Asynchronous FIFO (FIFO Generator, or AXI4-Stream Data FIFO with independent clocks) |
| An AXI-Stream link | AXI4-Stream Clock Converter or Data FIFO with independent clocks |

Two-flop synchronizer:
```verilog
(* ASYNC_REG = "TRUE" *) reg [1:0] sync;
always @(posedge clk_dst) sync <= {sync[0], level_from_src};
wire level_dst = sync[1];
```
Never pass a multi-bit bus through two flops: the bits can arrive in different cycles.
Xilinx also provides XPM macros: `xpm_cdc_single`, `xpm_cdc_pulse`, `xpm_cdc_gray`, `xpm_cdc_handshake`, `xpm_fifo_async`.

## Check

- `report_cdc` lists unsafe crossings.
- `report_timing_summary` shows "Inter-clock paths". Failing paths between unrelated clocks usually mean a missing synchronizer or a missing clock group.
