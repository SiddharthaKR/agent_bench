# Phase 4c-1: FPGA calculators and golden compare (global tools)

You work alone; nobody can answer questions. Read `briefs/common.md` (follow its "Test first (TDD)" section), `docs/plan-big-models.md` (Phase 4c), `src/types.ts` (`ToolSpec`), `src/tools/index.ts`, `src/session.ts` (how session-only tools such as `repo_map` are added) and `web/src/work/problems.ts`. When a choice is not settled here, take the smaller option and list it under "Choices I made" in `docs/rounds/2026-11-28-phase4c1.md` (write it as you go). Do not commit. Do not touch `config.local.json` or `workflows/workflow-1.json`.

**Rules:**
- **No new dependencies.** Plain TypeScript, Agent Bench's own code.
- **Another builder is changing the terminal and the bottom panel at the same time.** Do not edit `web/src/work/BottomPanel.tsx`, `web/src/work/terminal.ts`, `src/server/sse.ts` or `package.json`.
- Keep your UI in new files, plus at most a few lines in `WorkScreen.tsx` and `App.tsx` to mount it.

## 1. A calculator library: `src/calc/` (pure functions, shared by UI and agent)

Each function has unit tests with known values, written first.

- **`fixed.ts`, float ↔ fixed point:**
  - format `Q<m>.<n>`, signed or unsigned
  - rounding: truncate, round-half-up, round-half-even, toward zero
  - overflow: saturate or wrap
  - returns the integer code, hex and binary (with the sign bit marked), the value it stands for, the error, and whether it saturated
  - fixed → float from a hex, binary or signed integer code
  - a whole CSV column: convert each value and report the max abs error, RMS error, SQNR in dB, and how many values saturated
- **`cordic.ts`:**
  - rotation mode (sin/cos of an angle) and vectoring mode (magnitude and atan2) for N iterations at a given fixed-point width
  - returns each iteration's x, y, z, the gain K, the final values, and the error against `Math.sin/cos/atan2/hypot`
  - option for whether the result is compensated by 1/K
- **`crc.ts`:**
  - a generic CRC: width 1–64, poly, init, refin, refout, xorout
  - presets: CRC-8, CRC-16/CCITT-FALSE, CRC-16/MODBUS, CRC-32, CRC-32C, each tested against its standard check value for "123456789"
  - computes over bytes given as hex or text
  - **HDL generator:** a combinational parallel CRC update module in Verilog (and VHDL) for a data width D. Built by symbolic XOR expansion of the LFSR, so each next-state bit is an XOR of current-state bits and data bits. Test: simulate the generated Verilog with Icarus on the "123456789" bytes and get the preset check value. Skip with a clear message if `iverilog` is not on PATH.
- **`numbers.ts`:**
  - hex, binary and decimal, two's complement at a width
  - sign extension, bit slicing `[hi:lo]`
- **`sizing.ts`:**
  - bit growth: an add of N terms, a multiply a×b
  - accumulator width for N products
  - clock: period ↔ frequency
  - MMCM/PLL: a search for M, D, O that gives a target frequency from an input frequency within VCO limits passed as arguments (defaults for UltraScale+: VCO 800–1600 MHz)
  - FIFO depth from write rate, read rate, burst length and idle cycles
  - RF/DSP: ideal SNR = 6.02·N + 1.76 dB, ENOB from SINAD, dB↔linear (power and amplitude), NCO frequency word for a phase width and sample rate (with the actual frequency and error), decimation output rate
  - BRAM36/BRAM18/URAM count for width × depth, using the UltraScale+ aspect ratios, listed in a table in the code with a comment
  - AXI address range: base + size, giving the end address and whether it is aligned
- **`golden.ts`, golden compare:**
  - two CSVs (sim output and golden), matched by a key column or by row number
  - compares the chosen columns with a tolerance in LSBs (or absolute)
  - returns pass/fail, the number compared, the first mismatch (row, column, got, want, diff) and the largest diff
  - it can produce `Problem` rows for the Problems panel (file = the sim CSV, line = the row)

## 2. Agent tools (global: every project, every interactive session)

- One tool per area, each with explicit arguments:
  - `calc_fixed`, `calc_cordic`, `calc_crc` (also `generate_hdl: true` returns the module text; the agent writes it with `write_file` if it wants)
  - `calc_numbers`, `calc_sizing` (an `op` argument picks the calculation)
  - `golden_compare` (paths are inside the project; reuse the project-path check the file tools use)
- Each returns a short text answer the model can read (one result block, under 40 lines).
- **On by default** for the FPGA agent (add them to `agents/fpga/agent.json`). Other agents can list them.
- **Not in plan mode:** `golden_compare` reads files, so it is allowed there; the others are pure and also allowed in plan mode. Add them to the read-only set.
- Tests first:
  - each tool's argument validation (bad Q format, a width over 64, an unknown op)
  - the text output stays under 40 lines
  - `golden_compare` refuses a path outside the project
  - the tools appear for the FPGA agent

## 3. Calculators panel (UI)

- A **Calculators** view, opened from the left rail (a new icon after the existing ones), with sections:
  - Fixed point
  - CORDIC
  - CRC (with "Copy Verilog" / "Copy VHDL")
  - Numbers
  - Sizing
  - Golden compare (pick two project files and columns)
- It runs the same `src/calc` functions, imported into the web build. If that import is awkward, add `POST /api/calc` that calls them; the UI must not keep a second copy of the math.
- Inputs update the results live. Errors show inline, in plain words.
- It follows the existing look (`web/src/styles` tokens), dark and light.
- Tests: the panel's input parsing helpers (pure functions).

## Checks

- `npm.cmd install` first (this is a fresh worktree).
- `npx.cmd tsc --noEmit` (root and `web/`).
- `npx.cmd vitest run` with `C:/iverilog/bin` on PATH. 2 quality tests already fail on this PC because of its local config, and the process-tree kill test can flake under load; say if anything else fails.
- `npm.cmd run web:build`.
- Report the counts, each new test, and that you saw it fail first.
