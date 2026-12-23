---
name: block-design-address-map
description: Vivado block design Tcl structure, IP instantiation, AXI address map management, validation, and hardware handoff.
always: false
---
Use this when editing a Vivado block design (BD) kept in Tcl (`create_bd_design`, `create_bd_cell`, `assign_bd_address`).

## Keeping the Block Design in Tcl
- Treat the BD Tcl script as the source of truth in git; re-export after GUI or Tcl edits with `write_bd_tcl -force <file>.tcl`.
- Rebuild the project/BD in batch mode (`vivado -mode batch -source <bd>.tcl -notrace`).
- `make_wrapper` only writes the wrapper file. Add it and make it the top, or the project has no top and the hardware export fails with "No IPI block design hardware handoff files":
  `add_files -norecurse [make_wrapper -files [get_files <bd>.bd] -top]`, then `set_property top <bd>_wrapper [current_fileset]` and `update_compile_order -fileset sources_1`.

## Adding IP or Ports Safely
- Instantiate new IP with `create_bd_cell -type ip -vlnv ...` and connect clocks, resets, and AXI/AXI-Stream interfaces (`connect_bd_intf_net`, `connect_bd_net`).
- For AXI-Lite peripherals, connect to an AXI interconnect/SmartConnect master port and assign a **non-overlapping** offset and range with `assign_bd_address`.
- Check existing `assign_bd_address` lines in the BD Tcl before picking a new offset; keep ranges aligned to their size (e.g. 64K at `0x...0000`).
- Always run `validate_bd_design` and `save_bd_design` after modifying the BD.

## Adding a Debug Core (ILA)
- One core per clock, with its reset.
- `create_bd_cell -type ip -vlnv xilinx.com:ip:system_ila:1.1 <ila>`; CONFIG.C_MON_TYPE INTERFACE, C_NUM_MONITOR_SLOTS n, C_SLOT_<i>_INTF_TYPE xilinx.com:interface:axis_rtl:1.0.
- Slot i: `connect_bd_intf_net [get_bd_intf_pins -of_objects <stream net> -filter {MODE == Master}] [get_bd_intf_pins <ila>/SLOT_<i>_AXIS]`; clk/resetn: `connect_bd_net -net <net> <pin>`.

## Handoff and Verification
- Run implementation and check the routed timing summary for WNS >= 0 before exporting hardware.
- Export the hardware platform after implementation and the bitstream: `open_run impl_1`, then `write_hw_platform -fixed -include_bit -force -file <name>.xsa`. `-include_bit` needs a written bitstream; before implementation, run `generate_target all [get_files <bd>.bd]` and export without `-include_bit`.
- Check the export: the `.xsa` must contain `<bd>.hwh`. One with only `xsa.json` and `xsa.xml` has no hardware handoff, and Vitis then finds no valid OS for the processor.
- Keep `.bit` + `.hwh` pairs together when deploying to boards.
