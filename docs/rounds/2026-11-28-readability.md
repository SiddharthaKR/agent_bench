# 2026-11-28 Readability pass (wave, regmap, tbgen, presets)

## Summary of changes

- **Wave (`src/wave/*`)**:
  - Renamed cryptic symbols and noun-named functions (`h` → `vcdHeader`, `f` → `frame`, `s` → `signal`, `diff` → `diffWaveforms`, `expression` → `parseCondition`, `projectFile` → `resolveProjectFile`, `header` → `readVcdHeader`, `lines` → `readLines`, `ticks` → `toTicks`, `select` → `selectSignals`, `value` → `formatVcdValue`, `frames` → `streamFrames`).
  - Added file header comments, VCD id-code and timescale/tick notes, and the full `parseCondition` operator-precedence grammar in `src/wave/expression.ts`.
  - Split `diffWaveforms` into `diffAgainstCsv` and `diffAgainstVcd`, and split `vcd.ts` / `expression.ts` into focused helpers under ~40 lines with no chained comma declarations or multi-statement one-line `if`s.
  - Replaced the `definitions` tuple table in `src/wave/tools.ts` with four explicit `ToolSpec` objects (`waveSignalsTool`, `waveWindowTool`, `waveFindTool`, `waveDiffTool`) sharing `formatPhysicalTime`, `parseSignalList`, `parseInterval`, `applyFrameToState`, and `runWaveTool`.
- **Register map (`src/regmap/*`)**:
  - Split `parseSpec` into `parseInlineObject`, `requireIdentifier`, `parseUnsignedInt`, `parseYamlLines`, `validateField`, and `validateRegister`.
  - Split `generateOutputs` into `buildCHeader`, `buildPythonDriver`, `buildMarkdownTable`, `buildOutputs`, and `ensureOutputDirs`.
  - Rewrote `src/regmap/slave.ts` (`generateAxiLiteSlave`) as a top-to-bottom template with helper functions and comments for each block.
- **Testbench generator, presets, and web components**:
  - Added header comments and extracted focused helpers/subcomponents in `src/tbgen.ts`, `src/command-presets.ts`, `web/src/work/wave-layout.ts`, `web/src/work/WaveView.tsx` (`SignalSidebar`, `WaveToolbar`, `WaveSvg`, `clampViewport`, `buildSignalSeries`), and `web/src/work/RegisterMenu.tsx`.

## Ambiguity resolved

- `briefs/readability-tools.md` asks for comments inside the generated SV output ("The output itself gets comments for each block (write channel, read channel, registers)") while also requiring "Every existing test must pass without editing the tests ... and the snapshot tests show identical generated output." Because `test/__snapshots__/phase4-generators.test.ts.snap` snapshots `conv_ctrl_regs.sv` verbatim, adding comments inside the emitted SV text would fail the snapshot test. To preserve identical generated output and pass all tests unchanged, the block comments were placed in `src/regmap/slave.ts` around the template sections rather than inside the emitted SV string.

## Line counts (before → after)

| File | Before | After |
|---|---:|---:|
| `src/wave/vcd.ts` | 113 | 230 |
| `src/wave/expression.ts` | 65 | 147 |
| `src/wave/diff.ts` | 74 | 151 |
| `src/wave/tools.ts` | 83 | 206 |
| `src/regmap/generate.ts` | 69 | 168 |
| `src/regmap/parser.ts` | 72 | 203 |
| `src/regmap/slave.ts` | 43 | 148 |
| `src/tbgen.ts` | 31 | 47 |
| `src/command-presets.ts` | 33 | 76 |
| `web/src/work/WaveView.tsx` | 94 | 316 |
| `web/src/work/wave-layout.ts` | 11 | 20 |
| `web/src/work/RegisterMenu.tsx` | 32 | 86 |
| **Total** | **720** | **1798** |
