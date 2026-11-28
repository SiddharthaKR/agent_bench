---
name: pyrpl-fpga
description: PyRPL Red Pitaya FPGA module structure, 0x40300000 sys-bus register map, and Python hardware_modules sync.
always: false
---
PyRPL FPGA RTL lives under `pyrpl/fpga/rtl/`, paired with Python drivers under `pyrpl/hardware_modules/`.

## RTL and Sys-Bus Structure
- `red_pitaya_top.v` connects the PS/AXI interface to `red_pitaya_dsp.v`.
- `red_pitaya_dsp.v` routes 14-bit signed signals between DSP submodules (`red_pitaya_pid_block.v`, `red_pitaya_iq_block.v`, `red_pitaya_iir_block.v`, `red_pitaya_asg.v`, `red_pitaya_scope.v`, etc.).
- Submodule `i` is mapped to `0x40300000 + i * 0x10000 + (0x0000..0xFFFF)` (`0x403z00zz` is reserved for DSP input/output routing).
- Inside each submodule, registers are decoded on `sys_addr` / `addr` with `wen` (write) and a `casez (addr)` returning `rdata` and `ack`.

## Python Side and Change Rule
- `pyrpl/hardware_modules/*.py` (e.g. `pid.py`, `dsp.py`, `iq.py`) exposes each register via `IntRegister`, `FloatRegister`, `BoolRegister`, or `SelectRegister` with the matching hex offset.
- Rule: whenever you add or change a register, update **all three** together: the Verilog RTL (`wen` + `casez` readback), the register map documentation, and the Python attribute in `pyrpl/hardware_modules/`.
