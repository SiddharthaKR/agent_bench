# KCU116 LED walking pattern

Implement `rtl/led_pattern.sv` and write the board top `board/top.sv`. Both files are port skeletons with no behavior. The full public specification is `spec/SPEC.md`; board pins, I/O standards and the clock period are in `spec/board-facts.json` and the protected `board/board.xdc`. Do not change them.

Preserve the module and port declarations of the stub (`DIVIDER`, `clk`, `rst`, `en`, `leds[3:0]`). Reset is synchronous and active high and wins over `en`. The state is a step index 0 to 3 and a divider count; `leds` is `4'b0001 << idx`, a function of the index only, so it changes on the same edge as the index. The index advances once every `DIVIDER` enabled edges, wrapping from 3 to 0. Power-up equals the reset state.

Write the board top as `spec/SPEC.md` describes: a differential input buffer for the clock, a two-flop reset synchronizer (a high synchronized level is reset), `en` tied to 1, `DIVIDER = 150000000` (one step every 0.5 s at the 300 MHz facts-file clock), and the `leds` output driving `led[3:0]` directly. Keep the skeleton's module, parameter and port names. The workflow proves it in stages: simulation, Vivado synthesis, then place, route and timing.

Unknown hardware facts stay unknown. The LED polarity and the electrical level of an asserted reset switch are listed as gaps in `spec/board-facts.json`: do not assume them, and do not change the clock period to close timing.
