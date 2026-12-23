# Vivado block design Tcl commands

Use this when: you need to read or change a Vivado block design (.bd) with Tcl, or find the exact names of cells, pins, ports and nets.

日本語キーワード: ブロックデザイン, Tcl コマンド, セルの検索, ピン, 接続, 名前の確認

## How do I open a block design?

```tcl
open_project path/to/project.xpr
open_bd_design [get_files design_1.bd]
```
In Agent Bench, bd_info and bd_apply open the project and the design for you. Do not add these lines to bd_apply.

## How do I find names? (always do this before changing anything)

| What | Command |
|---|---|
| All blocks (cells) | `get_bd_cells` |
| Top-level ports | `get_bd_ports` and `get_bd_intf_ports` |
| Pins of one block | `get_bd_pins -of_objects [get_bd_cells my_block]` |
| Interface pins of one block (AXI, AXI-Stream) | `get_bd_intf_pins -of_objects [get_bd_cells my_block]` |
| All wire nets | `get_bd_nets` |
| All interface nets (AXI, AXI-Stream links) | `get_bd_intf_nets` |
| What a net connects | `get_bd_pins -of_objects [get_bd_nets my_net]` |
| The driver of an interface net | `get_bd_intf_pins -of_objects [get_bd_intf_nets my_link] -filter {MODE == Master}` |
| Clock pins only | `get_bd_pins -of_objects [get_bd_cells my_block] -filter {TYPE == clk}` |
| A property | `get_property CONFIG.FREQ_HZ [get_bd_pins my_block/clk_out1]` |
| IP versions installed | `get_ipdefs -filter {NAME == axi_gpio}` |

Use `puts` to print a result, for example `puts [get_bd_intf_nets]`.

## How do I add and configure a block?

```tcl
create_bd_cell -type ip -vlnv xilinx.com:ip:axi_gpio:2.0 my_gpio
set_property -dict [list CONFIG.C_GPIO_WIDTH {8} CONFIG.C_ALL_OUTPUTS {1}] [get_bd_cells my_gpio]
```
- `-vlnv` is vendor:library:name:version. Find it with ip_search or `get_ipdefs`.
- A Verilog module from the project: `create_bd_cell -type module -reference my_module my_module_0`.

## How do I connect things?

- Wires: `connect_bd_net [get_bd_pins a/clk_out1] [get_bd_pins b/clk]`
- Add a pin to an existing net: `connect_bd_net -net clk_main [get_bd_pins b/clk]`
- AXI or AXI-Stream links: `connect_bd_intf_net [get_bd_intf_pins a/M_AXIS] [get_bd_intf_pins b/S_AXIS]`
- To a top-level port: `connect_bd_net [get_bd_ports led] [get_bd_pins my_gpio/gpio_io_o]`
- Make a new top-level port: `make_bd_pins_external [get_bd_pins my_gpio/gpio_io_o]`

## How do I remove something?

`delete_bd_objs [get_bd_cells my_gpio]` (also removes its connections). `delete_bd_objs [get_bd_nets my_net]` removes one net.

## How do I give an AXI block an address?

`assign_bd_address` assigns all unmapped slaves. Check with `get_bd_addr_segs`.

## How do I finish?

```tcl
validate_bd_design
save_bd_design
```
After big changes, regenerate outputs before building: `generate_target all [get_files design_1.bd]`.

## Rules

- Block design commands start with `get_bd_`, `create_bd_`, `connect_bd_`, `delete_bd_`. Netlist commands (`get_cells`, `get_ports`, `get_pins`, `get_nets`) do not work on a block design.
- Put names in `[get_bd_... name]`, not bare strings.
- One command per line. Tcl has no `then` keyword outside `if {...} {...}`.
