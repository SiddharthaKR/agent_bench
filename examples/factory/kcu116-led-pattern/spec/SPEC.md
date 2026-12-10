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

## Structured requirements

The block below is the machine-checked form of this page. It restates the prose above; it adds no facts. Requirement IDs derive from `section` and `title`, so editing a statement keeps its ID. Every mandatory requirement names the required check (`gate`) or a declared named `check` that accepts it. Pins, clock periods and I/O standards are fact IDs from `board-facts.json`.

```requirements
{
	"schema": 1,
	"spec": "led-pattern",
	"version": 1,
	"target": { "board": "AMD KCU116", "boardRevision": "1.5", "part": "xcku5p-ffvb676-2-e" },
	"checks": [
		{ "name": "divider_rate", "description": "Static check that the board DIVIDER times the facts-file clock period equals the stated step time." },
		{ "name": "reset_synchronizer", "description": "Structural check that the reset switch passes through a two-flop synchronizer before rst." }
	],
	"clocks": [
		{ "name": "board_clk", "source": "board", "ports": ["clk_p", "clk_n"], "periodFact": "clk_period_ns" }
	],
	"ports": [
		{ "name": "clk", "scope": "core", "direction": "input", "width": 1, "connect": "net:board_clk" },
		{ "name": "rst", "scope": "core", "direction": "input", "width": 1, "connect": "net:rst_sync" },
		{ "name": "en", "scope": "core", "direction": "input", "width": 1, "connect": "tie:1'b1", "note": "The facts file lists no enable input, so none may be assumed." },
		{ "name": "leds", "scope": "core", "direction": "output", "width": 4, "connect": "net:leds" },
		{ "name": "clk_p", "scope": "top", "direction": "input", "width": 1, "pins": ["clk_p_pin"], "ioStandard": "clk_iostandard" },
		{ "name": "clk_n", "scope": "top", "direction": "input", "width": 1, "pins": ["clk_n_pin"], "ioStandard": "clk_iostandard" },
		{ "name": "reset_sw", "scope": "top", "direction": "input", "width": 1, "pins": ["reset_sw_pin"], "ioStandard": "single_ended_iostandard" },
		{ "name": "leds", "scope": "top", "direction": "output", "width": 4, "pins": ["led0_pin", "led1_pin", "led2_pin", "led3_pin"], "ioStandard": "single_ended_iostandard" }
	],
	"resets": [
		{ "name": "core_reset", "scope": "core", "port": "rst", "style": "sync", "polarity": "high" },
		{ "name": "switch_reset", "scope": "top", "port": "reset_sw", "style": "async", "polarity": "high", "assumed": true, "synchronizerStages": 2, "drives": "rst" }
	],
	"rates": [
		{ "name": "board_step", "divider": 150000000, "clock": "board_clk", "every": { "value": 0.5, "unit": "s" } }
	],
	"requirements": [
		{ "section": "core", "title": "reset priority", "kind": "reset", "statement": "While rst is 1 at a rising edge, idx and cnt become 0 regardless of en.", "acceptance": { "gate": "sim_core" } },
		{ "section": "core", "title": "enable hold", "kind": "behavior", "statement": "With rst 0 and en 0, idx and cnt hold; disabled edges never advance or lose progress.", "acceptance": { "gate": "sim_core" } },
		{ "section": "core", "title": "divider step", "kind": "throughput", "statement": "idx advances once per DIVIDER enabled edges; DIVIDER 1 advances on every enabled edge.", "quantity": { "value": 1, "unit": "step per DIVIDER enabled edges" }, "acceptance": { "gate": "sim_core" } },
		{ "section": "core", "title": "wrap", "kind": "behavior", "statement": "The step after idx 3 is idx 0; one full cycle takes 4 * DIVIDER enabled edges.", "acceptance": { "gate": "sim_core" } },
		{ "section": "core", "title": "walking output", "kind": "interface", "statement": "leds is 4'b0001 << idx, one lit LED walking from leds[0] to leds[3].", "width": 4, "acceptance": { "gate": "sim_core" } },
		{ "section": "core", "title": "output latency", "kind": "latency", "statement": "leds changes on the same clock edge as idx.", "quantity": { "value": 0, "unit": "cycles after idx" }, "acceptance": { "gate": "sim_core" } },
		{ "section": "core", "title": "power-up state", "kind": "reset", "statement": "Power-up state equals the reset state.", "acceptance": { "gate": "sim_core" } },
		{ "section": "top", "title": "target part", "kind": "interface", "statement": "kcu116_led_pattern synthesizes for part xcku5p-ffvb676-2-e.", "acceptance": { "gate": "synth" } },
		{ "section": "top", "title": "differential clock input", "kind": "clock", "statement": "The clk_p/clk_n pair enters through a differential input buffer.", "acceptance": { "gate": "synth" } },
		{ "section": "top", "title": "reset synchronizer", "kind": "reset", "statement": "reset_sw passes through a two-flop synchronizer; a high synchronized level is reset.", "acceptance": { "check": "reset_synchronizer" } },
		{ "section": "top", "title": "step rate", "kind": "throughput", "statement": "DIVIDER is 150000000, one step every 0.5 s at the facts-file clock.", "quantity": { "value": 0.5, "unit": "s per step" }, "acceptance": { "check": "divider_rate" } },
		{ "section": "top", "title": "pin assignment", "kind": "interface", "statement": "Ports use exactly the facts-file pins and I/O standards; placement and routing complete with no blocking DRC violation.", "acceptance": { "gate": "impl" } },
		{ "section": "top", "title": "timing closure", "kind": "timing", "statement": "Nonnegative setup and hold slack for the facts-file clock, no unconstrained required path, target period unchanged.", "acceptance": { "gate": "timing" } },
		{ "section": "top", "title": "bitstream", "kind": "artifact", "statement": "A fresh nonempty .bit file for the same revision.", "acceptance": { "gate": "bitstream" } }
	]
}
```
