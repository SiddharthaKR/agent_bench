---
name: block-design-address-map
description: Vivado block design Tcl structure, IP instantiation, AXI address map management, validation, and hardware handoff.
always: false
---
Use this when editing a Vivado block design (BD) kept in Tcl (`create_bd_design`, `create_bd_cell`, `assign_bd_address`).

## Keeping the Block Design in Tcl
- Treat the BD Tcl script as the source of truth in git; re-export after GUI or Tcl edits with `write_bd_tcl -force <file>.tcl`.
- Rebuild the project/BD in batch mode (`vivado -mode batch -source <bd>.tcl -notrace`) and regenerate the HDL wrapper (`make_wrapper -files [get_files <bd>.bd] -top`).

## Adding IP or Ports Safely
- Instantiate new IP with `create_bd_cell -type ip -vlnv ...` and connect clocks, resets, and AXI/AXI-Stream interfaces (`connect_bd_intf_net`, `connect_bd_net`).
- For AXI-Lite peripherals, connect to an AXI interconnect/SmartConnect master port and assign a **non-overlapping** offset and range with `assign_bd_address`.
- Check existing `assign_bd_address` lines in the BD Tcl before picking a new offset; keep ranges aligned to their size (e.g. 64K at `0x...0000`).
- Always run `validate_bd_design` and `save_bd_design` after modifying the BD.

## Handoff and Verification
- Run implementation and check the routed timing summary for WNS >= 0 before exporting hardware.
- Export the hardware platform with `write_hw_platform -fixed -include_bit -force -file <name>.xsa`, and keep `.bit` + `.hwh` pairs together when deploying to boards.
