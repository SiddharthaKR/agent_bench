# KCU116 debounced press counter

Implement `rtl/press_counter.sv` and connect its count to LEDs 0 through 3 in `board/top.sv`. The board wrapper already supplies the synchronized center press button and reset switch. Keep the board ports, clock buffer, 300 MHz clock, and synchronizers.

Preserve the module and port declarations. Reset is synchronous and active high. Reset clears the count, the accepted button level, and the filter. After reset, an accepted button level changes only after exactly `STABLE_CYCLES` consecutive rising clock edges at the opposite sampled level. Any intervening sample at the accepted level restarts qualification. A qualified rising transition increments the count once. A held press or a short release cannot increment it again. Saturate at 15. Support integer `STABLE_CYCLES` values of at least 1. The board default qualifies approximately 1 ms of steady input.

The KCU116 v1.5 inputs and LEDs use the pin assignments in the protected XDC, taken from the installed AMD board definition. The LEDs display the binary count. The reset switch is DIP switch 1.

For a threshold of three, the first two consecutive high samples after reset leave the count at zero. The third high sample changes the count to one on that edge. With a threshold of one, the first high sample qualifies. The threshold is a cycle count. Use a storage width appropriate for the range of the qualification count so the default fits the device.
