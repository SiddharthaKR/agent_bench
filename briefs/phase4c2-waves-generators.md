# Phase 4c-2: waveform tools, register map generator, testbench skeleton, Vivado tool templates

You work alone; nobody can answer questions. Read `briefs/common.md` (follow its "Test first (TDD)" section), `docs/plan-big-models.md` (Phase 4c), `src/types.ts` (`ToolSpec`), `src/tools/index.ts`, `src/session.ts` (how session-only tools such as `repo_map` are added), `src/repo-map.ts` (its Verilog/VHDL port parser), `src/project.ts` (`projectTemplateJson`) and `web/src/work/ImagePreview.tsx`. When a choice is not settled here, take the smaller option and list it under "Choices I made" in `docs/rounds/2026-11-28-phase4c2.md` (write it as you go). Do not commit. Do not touch `config.local.json` or `workflows/workflow-1.json`.

**Rules:**
- **No new dependencies.** Plain TypeScript, Agent Bench's own code.
- **Two other builders are working at the same time:** one on the terminal and bottom panel, one on `src/calc/` and a Calculators panel. Do not edit `web/src/work/BottomPanel.tsx`, `web/src/work/terminal.ts`, `src/server/sse.ts`, `package.json` or anything under `src/calc/`.
- Put your code in new files: `src/wave/`, `src/regmap/`, `src/tbgen.ts`. Change existing files only by a few lines to register tools and routes.

## 1. Waveform tools for the agent: `src/wave/`

- **`vcd.ts`, a VCD parser:**
  - reads the header: `$timescale`, `$scope`/`$upscope`, `$var` (type, width, id code, reference with an optional `[msb:lsb]`)
  - reads value changes: scalars `0 1 x z` and vectors `b...`/`r...`, under `#time`
  - streams line by line, so a large file never fully expands into memory
  - limits: files up to 200 MB; at most 2,000 signals are indexed. Only the chosen signals' changes are kept for a query.
  - Tests use small hand-written VCDs, including one written by Icarus from a tiny testbench (skip with a message if `iverilog` is missing).
- **Agent tools.** All take `file` (a project path; reuse the project-path check), all are read-only, and all are allowed in plan mode:
  - **`wave_signals`:** the scope tree with widths, filtered by an optional `match` substring; at most 200 lines.
  - **`wave_window`:**
    - arguments: `signals` (names or `scope.name`), `from`, `to` (times in the file's timescale; suffixes ns, us, ps are accepted)
    - returns a compact table, one row per time where any chosen signal changes: time, then each value in hex (binary for 1-bit), `x`/`z` shown as such
    - at most 60 rows; it says how many were cut
  - **`wave_find`:**
    - arguments: `expr` and an optional `after` time
    - returns the first time `expr` is true, with the values of the signals in it
    - the expression language is small and hand-written, with no `eval`: signal names, integer literals (decimal, `0x`, `'h`, `'b`), `== != < > <= >=`, `&& || !`, parentheses, `rose(sig)`, `fell(sig)`, `isx(sig)`
    - a parse error explains where it failed
  - **`wave_diff`:**
    - two VCD files (good and bad) and optional `signals`
    - returns the first time any common signal differs, its two values, and a `wave_window`-style table of 5 changes before and after
    - a CSV mode (`golden` = CSV path, with a `time` column plus columns named like signals) compares sampled values instead
- **On by default** for the FPGA agent (`agents/fpga/agent.json`).
- Tests first, each with its own small fixture: the parser (scopes, vectors, x/z, timescale), the window row cap, every `wave_find` operator and a parse error, the diff's first divergence, the CSV mode, and a path outside the project is refused.

## 2. A simple waveform view for the user

- Opening a `.vcd` from the file tree opens a **Wave** tab, next to the image and text tabs.
  - A signal picker on the left, searchable.
  - Chosen signals are drawn as an SVG in the page: 1-bit signals as high/low lines, buses as hex value boxes, x in red.
  - Zoom and pan with buttons and the mouse wheel. A time ruler. Click to put a cursor that shows each value.
- It uses a new route, `GET /api/wave?folder&path&signals&from&to`, which returns the parsed changes from `src/wave/` (the same code as the agent tools), capped at 20,000 changes per request.
- `#t=<time>` on the tab, or an "Open at" button in a `wave_find` result step in the feed, opens it centred at that time.
- **Not in scope:** GTKWave integration.
- Tests: the route (caps, path check) and the pure layout helpers (time → x, bus value boxes).

## 3. Register map generator: `src/regmap/`

- **Input:** a YAML subset file (`regs.yaml`). Write a tiny parser for exactly this shape and no more:
  ```yaml
  name: conv_ctrl
  data_width: 32
  base: 0x80000000
  registers:
    - name: ctrl
      offset: 0x0
      access: rw        # rw, ro, wo, rw1c
      fields:
        - { name: start, bits: "0", reset: 0, doc: "Start one frame" }
        - { name: mode,  bits: "3:1", reset: 0 }
    - name: status
      offset: 0x4
      access: ro
      fields:
        - { name: busy, bits: "0" }
  ```
- **Validation:** offsets aligned to `data_width/8`; no overlapping offsets; fields inside the width and not overlapping; names are identifiers; access is known; reset fits the field. Each error names the register and field.
- **Outputs**, written to a folder the user picks inside the project (default `regmap_out/`):
  - `<name>_regs.sv`: an AXI4-Lite slave. Write and read channels, ready/valid handled properly, SLVERR on an unmapped address. rw registers are flops with field resets. ro fields are module inputs. wo fields pulse for one cycle. rw1c bits are cleared by writing 1 and set by a hardware input.
  - `<name>_regs.h`: C `#define`s for offsets, field masks and shifts.
  - `<name>_regs.py`: a small class over PYNQ `MMIO` with read and write per register and properties per field. It only imports `pynq` when used; there is no dependency here.
  - `<name>_regs.md`: a Markdown table of the register map.
- **Agent tool** `regmap_generate {spec, out_dir}`, and a "Generate" action in the file tree's context menu for `.yaml` files with a `registers:` key.
- Tests first:
  - parser and validation errors
  - output snapshots for the example
  - the generated SV compiles with Icarus (`-g2012`), and a small generated-by-test testbench does an AXI write then read of `ctrl` and reads `status` from its input (skip if `iverilog` is missing)

## 4. Testbench skeleton from a module: `src/tbgen.ts`

- Given a Verilog/SV file and a module name, it uses the repo-map parser for ports, directions and widths, and writes `tb_<module>.sv`:
  - a clock (it finds `clk`/`aclk`/`clock`) and a reset (it finds `rst`, `rst_n`, `aresetn` and their polarity)
  - all ports declared and the DUT instantiated by name
  - `$dumpfile("dump.vcd"); $dumpvars(0, tb_<module>);`
  - a simple stimulus block with TODO comments, and a `$finish` after a timeout
  - for xsim users, a `dump_vcd.tcl` next to it with `open_vcd; log_vcd [get_objects -r /*]; run all; close_vcd`
- Agent tool `tb_generate {file, module, out}`.
  - If the existing `tb_skeleton` tool already does part of this, extend that tool instead and say so under "Choices I made".
- Tests: port widths and directions, clock and reset detection (both polarities), and the generated file compiles with Icarus alongside the DUT.

## 5. Vivado and Vitis tool templates (no Vivado on this PC; templates only)

- Extend `projectTemplateJson` with optional entries, plus a `templates` list the "+ Add command" form offers as presets:
  - `bd_image`: `vivado -mode batch -source scripts/bd_image.tcl`
  - `bd_tcl`: `write_bd_tcl -force bd/design_1.tcl` through a script
  - `validate_bd`
  - `report_util`, `report_timing`
  - `xsa`: `write_hw_platform -fixed -include_bit -force design_1.xsa`
  - `hls_csim`, `hls_csynth`
- **Scripts:** write each script under `scripts/agentbench/*.tcl` **only when the user adds that preset**, never on its own.
  - Each script has a comment header saying what it does and which variables to edit (project path, BD name).
  - `bd_image.tcl` uses `write_bd_layout -force -format svg bd.svg`.
- Tests: every preset's command and script text is non-empty, the Tcl has its header, adding a preset writes the script once and never overwrites an existing one.

## Checks

- `npm.cmd install` first (this is a fresh worktree).
- `npx.cmd tsc --noEmit` (root and `web/`).
- `npx.cmd vitest run` with `C:/iverilog/bin` on PATH. 2 quality tests already fail on this PC because of its local config, and the process-tree kill test can flake under load; say if anything else fails.
- `npm.cmd run web:build`.
- Report the counts, each new test, and that you saw it fail first.
