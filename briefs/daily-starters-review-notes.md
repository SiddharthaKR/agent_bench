# Review notes for the daily-work starters (Siddhartha, 2026-11-28)

The five flows (ZCU208 reference update, new project, PyRPL GitHub, Vitis new/update, Vivado new/update) are only **examples** of the owner's kinds of work. He will rarely focus on ZCU208 specifically. So:

- **Core starters are general:**
  - `zcu208-ref` → `vivado-bd-ref`: any Vivado project whose block design is kept in Tcl. It detects the build/timing scripts and makefile, the IPs and the free address ranges generically, with nothing ZCU208-only in its logic.
  - `pyrpl` → `git-hdl-repo`: any existing Git HDL repo. It detects the HDL folders, testbenches and build scripts, and writes `sim`/`lint` commands.
  - Board/part presets are a data list (ZCU208 is one entry, plus a "custom part"). Adding a board is one line.
- **Core skills stay general:** `vivado-batch`, `vitis-hls`, `vitis-app`, and `block-design-address-map` (the general version of the ZCU208 one).
- **ZCU208- and PyRPL-specific content moves to `examples/`:** `examples/zcu208/` and `examples/pyrpl/`, each with its skill, workflow and a README saying it is a sample of the owner's work. Deleting either folder must not break the app; the same rule as `examples/eval/`.
- The general workflows (`vivado-feature`, `hls-kernel`, `vitis-app`, and `bd-update` as the general form of `zcu208-update`) stay in the core `workflows/`.
