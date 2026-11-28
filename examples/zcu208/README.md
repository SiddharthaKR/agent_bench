# ZCU208 Base Design Example

This folder is a **sample** of the owner's ZCU208 RFSoC-PYNQ work, not part of the core harness.

- `zcu208-base-design.md`: optional FPGA agent skill covering the ZCU208 RFSoC-PYNQ base design (`base.tcl`, RFDC/DMA/INTC IPs, `0x80000000`–`0x8FFFFFFF` PL AXI-Lite map, and `.bit`/`.hwh` PYNQ handoff).
- `zcu208-update.json`: optional workflow tailored to that base design.

Deleting `examples/zcu208/` does not break the app, its build, or its tests.
The core general equivalents are `vivado-bd-ref` (starter), `block-design-address-map` (skill), and `workflows/bd-update.json` (workflow).
