# PyRPL FPGA Example

This folder is a **sample** of the owner's PyRPL Red Pitaya FPGA work, not part of the core harness.

- `pyrpl-fpga.md`: optional FPGA agent skill covering `pyrpl/fpga/rtl/` (`red_pitaya_*` DSP modules), the `0x40300000` sys-bus map, and keeping `pyrpl/hardware_modules/*.py` in sync.
- `pyrpl-change.json`: optional workflow for updating RTL, register map, and Python attributes together.

Deleting `examples/pyrpl/` does not break the app, its build, or its tests.
The core general equivalent is the `git-hdl-repo` starter.
