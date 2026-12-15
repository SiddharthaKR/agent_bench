---
name: vitis-app
description: Building bare-metal or Linux Vitis applications from an XSA, using xparameters.h and Xil_In32/Xil_Out32.
always: false
---
A Vitis embedded application targets a hardware platform exported from Vivado as an `.xsa` file.

## Unified Python API vs Classic XSCT
- Unified (Vitis 2023.2+): run `vitis -s scripts/create_platform_app.py` using `client = vitis.create_client()`, `client.set_workspace(path=...)`, `platform = client.create_platform_component(name=..., hw_design=<xsa>, os=..., cpu=...)`, `platform.build()`, `client.create_app_component(name=..., platform=<xpfm>, domain=<os>_<cpu>)`, `app.import_files(from_loc="src", files=[...])` and `app.build()`.
  - The domain is named `<os>_<cpu>`, for example `standalone_psu_cortexa53_0`. The platform object has no `get_xpfm_path()`: the `.xpfm` is at `<workspace>/<platform>/export/<platform>/<platform>.xpfm`.
- Classic XSCT (deprecated in 2025.2, still works): run `xsct scripts/create_platform_app.tcl` using `platform create -hw ... -proc ... -os ...`, `platform generate`, `app create`, `app build`.
- On Windows keep the workspace path short: the board support package build fails with "opening dependency file ... No such file or directory" near the 260-character path limit.
- "Valid OSes are '[]'" means the `.xsa` has no `.hwh` hardware handoff: export it again from Vivado (see block-design-address-map).
- On Zynq UltraScale+ (the private target RFSoC board), typical processors are `psu_cortexa53_0` (64-bit APU) and `psu_cortexr5_0` (32-bit RPU).

## Register Access in C
- Include `"xparameters.h"` and `"xil_io.h"`.
- Use the generated `XPAR_<IP>_BASEADDR` macros from `xparameters.h` with `Xil_Out32(addr, val)` and `Xil_In32(addr)` for AXI-Lite peripheral access.
- Do not hardcode peripheral addresses that already appear in `xparameters.h`.
