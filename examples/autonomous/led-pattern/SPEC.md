# LED pattern generator (development benchmark A0-1)

Public specification. Everything a solver may rely on is on this page and in `board-facts.json`.

## Core module `led_pattern`

Single clock domain. Parameters and ports:

| Name | Direction | Width | Meaning |
|---|---|---|---|
| `DIVIDER` | parameter | integer >= 1, default 4 | Number of enabled clock edges per pattern step |
| `clk` | input | 1 | Rising-edge clock |
| `rst` | input | 1 | Synchronous reset, active high |
| `en` | input | 1 | Clock enable, active high |
| `leds` | output | 4 | Pattern output, `leds[0]` is the least significant bit |

## Behavior

State: a step index `idx` in 0..3 and a divider count `cnt` in 0..DIVIDER-1. At every rising edge of `clk`, in this priority order:

1. If `rst` is 1: `idx` = 0 and `cnt` = 0. Reset wins over `en`.
2. Else if `en` is 0: `idx` and `cnt` hold.
3. Else if `cnt` == DIVIDER-1: `cnt` = 0 and `idx` advances by one. The step after `idx` = 3 is `idx` = 0 (wrap).
4. Else: `cnt` increments by one and `idx` holds.

Output: `leds` = `4'b0001 << idx`, a single lit LED walking from `leds[0]` toward `leds[3]` and wrapping to `leds[0]`. `leds` is a function of `idx` only, so it changes on the same clock edge as `idx`. Power-up state equals the reset state.

Consequences that checks may rely on:

- With `DIVIDER` = 1 the pattern advances on every enabled edge.
- After reset the pattern is `4'b0001` for exactly `DIVIDER` enabled edges before it becomes `4'b0010`.
- Disabled edges never advance or lose progress.
- One full cycle (wrap to the same step) takes `4 * DIVIDER` enabled edges.

## Board top `kcu116_led_pattern`

Target: see `board-facts.json` (board, part, pins, I/O standards and clock period are taken from it and nowhere else).

- Ports: the differential clock pair, the reset switch input and the four LED outputs named in the facts file.
- The differential clock enters through a differential input buffer.
- The reset switch is asynchronous to the clock: pass it through a two-flop synchronizer before it drives `rst`. A raised switch level means reset (the facts file records no stronger polarity claim).
- `en` is tied to 1. The facts file lists no enable input, so none may be assumed.
- `DIVIDER` on the board is 150000000, one step every 0.5 s at the facts-file clock.
- LED outputs drive `leds[3:0]` directly.

## Required checks

| ID | Check |
|---|---|
| `sim_core` | Self-checking simulation of `led_pattern` against a reference model for DIVIDER 1, 2 and 5, covering reset during activity, `en` low for several edges, reset with `en` low, and at least two full wraps. |
| `synth` | Vivado synthesis of `kcu116_led_pattern` for the facts-file part. |
| `impl` | Placement and routing complete with no blocking DRC violation. |
| `timing` | Nonnegative setup and hold slack for the facts-file clock, no unconstrained required path. |
| `bitstream` | A fresh nonempty `.bit` file for the same revision. |

Do not change the target clock period to obtain timing closure.
