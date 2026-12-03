---
name: vitis-app
description: Building bare-metal or Linux Vitis applications from an XSA, using xparameters.h and Xil_In32/Xil_Out32.
always: false
---
A Vitis embedded application targets a hardware platform exported from Vivado as an `.xsa` file.

## Unified Python API vs Classic XSCT
- Unified (Vitis 2023.2+): run `vitis -s scripts/create_platform_app.py` using `vitis.create_client()`, `create_platform_component(..., hw_design=..., os=..., cpu=...)`, `create_app_component(...)`, and `app.build()`.
- Classic XSCT: run `xsct scripts/create_platform_app.tcl` using `platform create -hw ... -proc ... -os ...`, `platform generate`, `app create`, `app build`.
- On Zynq UltraScale+ (the private target RFSoC board), typical processors are `psu_cortexa53_0` (64-bit APU) and `psu_cortexr5_0` (32-bit RPU).

## Register Access in C
- Include `"xparameters.h"` and `"xil_io.h"`.
- Use the generated `XPAR_<IP>_BASEADDR` macros from `xparameters.h` with `Xil_Out32(addr, val)` and `Xil_In32(addr)` for AXI-Lite peripheral access.
- Do not hardcode peripheral addresses that already appear in `xparameters.h`.
