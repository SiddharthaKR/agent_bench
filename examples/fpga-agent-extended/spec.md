# Spec: PWM generator with a 16-cycle period

Module name: `pwm` (file `rtl/pwm.sv`)

| Port | Direction | Width | Meaning |
|------|-----------|-------|---------|
| clk  | input  | 1 | clock, everything happens on the rising edge |
| rst  | input  | 1 | synchronous reset, active high |
| duty | input  | 5 | number of high cycles per period (16 or more: always high) |
| out  | output | 1 | PWM output (registered) |

- A period is 16 clock cycles, numbered k = 0 to 15. The first rising edge after `rst` goes low is cycle 0.
- `duty` is sampled only at the rising edge of cycle 0. A change during a period takes effect at the next period.
- After the rising edge of cycle k, `out` is 1 if k < sampled duty, otherwise 0.
- While `rst` is 1 at a rising edge, `out` becomes 0 and the next period starts again at cycle 0.
