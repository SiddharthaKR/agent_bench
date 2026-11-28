# Readability pass: wave, register map, testbench generator, presets

You work alone; nobody can answer questions. Read `briefs/common.md` and `docs/plan-big-models.md` ("Easy to understand and change"). Do not commit. Do not touch `config.local.json` or `workflows/workflow-1.json`. Write notes in `docs/rounds/2026-11-28-readability.md`.

**Goal:** a newcomer can open these files and follow them. **Behaviour must not change.** Every existing test must pass without editing the tests, except where a test reached into a private name you renamed. If so, say which ones.

**Files:**
- `src/wave/vcd.ts`, `src/wave/expression.ts`, `src/wave/diff.ts`, `src/wave/tools.ts`
- `src/regmap/*`
- `src/tbgen.ts`, `src/command-presets.ts`
- `web/src/work/WaveView.tsx`, `web/src/work/wave-layout.ts`, `web/src/work/RegisterMenu.tsx`

Do not edit any other file. Two other builders are changing other parts of the code at the same time.

## What to do

- **Names:** one-letter and cryptic names become clear ones (`h` → `vcdHeader`, `f` → `frame`, `s` → `signal`). Functions named after a noun get verb names (`diff` → `diffWaveforms`, `expression` → `parseCondition`).
- **Structure:**
  - Replace the `definitions` tuple table in `tools.ts` with four explicit `ToolSpec` objects that share small helpers.
  - Each function does one thing. Split anything over about 40 lines.
  - No chained comma declarations (`const a = 1, b = 2`), and no dense one-line `if`/`for` bodies holding several statements.
- **Comments:**
  - A header comment at the top of each file: what it is for and how it fits (for example "Reads VCD files written by xsim/Icarus; used by the wave_* agent tools and the Wave tab").
  - Short comments on the non-obvious parts: VCD id codes, the timescale and ticks, the expression grammar (write the grammar in a comment), and AXI4-Lite handshakes in the generated SV.
- **Generated HDL:** the register-map generator's SV output keeps its behaviour, but the generator code should read as a template, top to bottom. The output itself gets comments for each block (write channel, read channel, registers).
- **Formatting:** use the project's normal style (tabs, the existing lint and format setup if there is one).

## Checks

- `npm.cmd install` first (this is a fresh worktree).
- `npx.cmd tsc --noEmit` (root and `web/`).
- `npx.cmd vitest run` with `C:/iverilog/bin` on PATH. The process-tree kill test can flake under load; say if anything else fails.
- `npm.cmd run web:build`.
- Confirm the wave, regmap, tbgen and preset tests pass unchanged, and the snapshot tests show identical generated output.
- Report the line counts before and after per file.
