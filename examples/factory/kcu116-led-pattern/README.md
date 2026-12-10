# KCU116 LED walking pattern (factory example)

A reusable factory example, selectable in the app as the **KCU116 LED pattern (Factory)** starter. The model is chosen in the app. The folder holds only public material: `TASK.md`, `spec/SPEC.md` and `spec/board-facts.json` (copied from `examples/autonomous/led-pattern`), port-only skeletons `rtl/led_pattern.sv` and `board/top.sv` (no behavior), the protected XDC from the facts file, and public simulation and Vivado checks. The hidden evaluator is not part of it.

`node checks/simulate.mjs core` checks the core for DIVIDER 1, 2 and 5. `node checks/simulate.mjs` adds the board top. `node checks/synthesis.mjs` (synthesis only) and `node checks/implementation.mjs` (place, route, timing, bitstream) need `FACTORY_VIVADO`. The workflow runs them in that order, so a run shows how far a model got.
