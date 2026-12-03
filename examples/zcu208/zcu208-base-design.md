---
name: zcu208-base-design
description: Private target RFSoC (RFSoC-PYNQ) base design structure, IPs, AXI address map, and safe ways to add IP or ports.
always: false
---
The private target RFSoC base design (Vivado 2025.2; the exact device and board part are set in `base.tcl`, so read them from there instead of guessing) is built from `base.tcl`, `build_bitstream.tcl`, `check_timing.tcl`, and `handoff.tcl`.

## Structure and Flow
- `base.tcl`: creates project `base` and block design `base` (top wrapper `base_wrapper.v`).
- Key IPs: `zynq_ultra_ps_e` (`zynq_ultra_ps_e_0`), `usp_rf_data_converter` (RFDC), `axi_dma` (offload engine + radio receiver real/imag channels), `axi_intc`, `clk_wiz`, `ddr4`.
- `build_bitstream.tcl`: opens `base/base.xpr`, adds `base_wrapper.v` and `vivado/constraints/base.xdc`, runs `launch_runs impl_1 -to_step write_bitstream -jobs 4`.
- `check_timing.tcl`: checks `base/base.runs/impl_1/base_wrapper_timing_summary_routed.rpt` for `All user specified timing constraints are met.`.
- `handoff.tcl`: runs `write_hw_platform -fixed -include_bit -force -file ./base.xsa`, `validate_hw_platform`, and copies `base.bit` and `base.hwh`.

## Adding IP or Ports Safely
- PL AXI-Lite peripherals map into `0x80000000`â€“`0x8FFFFFFF` under `zynq_ultra_ps_e_0/Data`.
- Connect new AXI-Lite slaves to an AXI interconnect/SmartConnect master port, assign a non-overlapping 64K address with `assign_bd_address`, and run `validate_bd_design`.
- For PYNQ (`Overlay("base.bit")`), always copy the newly generated `base.bit` and `base.hwh` pair together to the board.
