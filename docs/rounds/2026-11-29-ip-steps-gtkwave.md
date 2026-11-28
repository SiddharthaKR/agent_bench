# Round notes: IP pin lookup, disabling workflow steps, Open in GTKWave

## What was built

### Part 1: Vivado IP lookup and IP pins
- **Discovery & catalog (`src/tools/ip/discovery.ts`, `src/tools/ip/xml.ts`, `src/tools/ip/catalog.ts`)**:
  - Reads `vivado.root` from `config.json` / `config.local.json`; when unset, checks `XILINX_VIVADO`, `vivado` on `PATH`, and the newest of `C:/AMDDesignTools/<ver>`, `C:/Xilinx/<ver>`, `/tools/Xilinx/<ver>`, `/opt/Xilinx/<ver>`. Handles both `<root>/Vivado/data/ip/xilinx` and `<root>/data/ip/xilinx` without starting Vivado. Caches found roots and parsed IP catalogs per process.
  - Exposes `ip_search`, `ip_pins`, and `ip_params` tools (`src/tools/ip/tools.ts`, registered in `src/tools/index.ts` and enabled in `agents/fpga/agent.json`), returning a single actionable line mentioning `vivado.root` when no install is found.
- **Pins up front (`src/tools/ip/bd.ts`, `src/session.ts`, `src/agent.ts`, `src/engine.ts`, `src/index.ts`, `src/cli.ts`)**:
  - Reads block-design Tcl referenced by `project.json` commands (falling back to `*.tcl` files containing `create_bd_cell`), builds a compact `## IP reference` block (capped at 9000 chars, trimming placed IPs to interfaces/pins named in the task), and appends it to the first user message sent to the model.
- **Switches (`src/tools/ip/settings.ts`, `src/agent-store.ts`, `web/src/agents/AgentsScreen.tsx`, `web/src/agents/logic.ts`, `src/workflow-settings.ts`, `web/src/workflows/StepCard.tsx`)**:
  - Per-agent `IP pins up front` checkbox saved in `agent.json` (`ipPins`, default on for `fpga`, off for others).
  - Per-workflow agent step `Allow IP pins up front` checkbox saved as `ipPins: false` when off.
- **Tests & fixtures**: `test/fixtures/vivado/`, `test/ip-catalog.test.ts`, `test/ip-agent.test.ts`, `test/session.test.ts`, `test/agent-store.test.ts`, `test/tools.test.ts`.

### Part 2: Disable a workflow step
- **Engine & validation (`src/workflow.ts`, `src/workflow-settings.ts`)**:
  - Disabled steps (`enabled: false`) are marked `skipped` with `Skipped (disabled)` and skipped during execution, including parallel groups and `run_workflow`.
  - Jumps (`onFail.goTo`, `resume`) targeting a disabled step advance to the next enabled step, or finish the run if none remain.
  - `validateWorkflow` accepts workflows where all steps are disabled while still rejecting unknown `goTo` targets.
- **UI & tests (`web/src/workflows/StepCard.tsx`, `web/src/workflows/WorkflowGraph.tsx`, `web/src/workflows/logic.ts`, `test/workflow.test.ts`, `web/src/workflows/settings.test.ts`)**:
  - Added `Step enabled` checkbox to step editor, preserved `enabled` across step type changes, and rendered `Skipped (disabled)` in the card and graph.

### Part 3: Open in GTKWave
- **Server (`src/server/gtkwave.ts`, `src/server/http.ts`, `src/config.ts`, `config.json`)**:
  - Added `gtkwave` config setting and `findGtkWave` (config -> `PATH` -> `C:/iverilog/gtkwave/bin/gtkwave.exe`).
  - Added `GET /api/gtkwave` (`{ available }`) and `POST /api/gtkwave` (`{ folder, path }`) which validates the VCD path is inside the open folder and spawns GTKWave detached.
- **UI & settings (`web/src/settings.tsx`, `web/src/work/WaveView.tsx`, `web/src/work/WorkScreen.tsx`, `web/src/settings.test.ts`, `test/gtkwave.test.ts`)**:
  - Added `GTKWave button` switch in gear settings (default on).
  - Added `Open in GTKWave` button in `WaveView` header when GTKWave is available and the setting is enabled.

### Docs
- Updated `docs/GUIDE.md`, `web/src/guide/steps.ts`, and `docs/HOWTO.md`.

## Decisions to confirm
- Extended `src/shared/api.ts` types via TypeScript module augmentation in `src/workflow-settings.ts` (and `AgentDetail`/`AgentUpdate` via `src/tools/ip/settings.ts`) to avoid editing `src/shared/*`.
- Case-insensitive matching of task words against placed IP interface/port names in `ipReference` so prose/lowercase references (e.g. `gpio` matching `GPIO`) still include the relevant placed IP interface.

## Checks
- `npx.cmd tsc --noEmit`: passed (0 errors).
- `npx.cmd tsc --noEmit -p web/tsconfig.json`: passed (0 errors).
- `npm.cmd run web:build`: passed (`vite build` succeeded).
- `npx.cmd vitest run --testTimeout=60000 --hookTimeout=60000` (with `C:\iverilog\bin` on `PATH`): 154/155 files passed (1078/1079 tests) in the full parallel run; `test/saved-runs.test.ts` timed out once under parallel load and passed 5/5 on re-run (`npx.cmd vitest run test/saved-runs.test.ts --testTimeout=60000 --hookTimeout=60000`).
- `ip_pins axi_dma` against real Vivado install (`C:\AMDDesignTools\2025.2`):
```text
ROOT: C:\AMDDesignTools\2025.2
xilinx.com:ip:axi_dma:7.1 (component.xml in axi_dma_v7_1)
  interfaces (get_bd_intf_pins):
    S_AXI_LITE [aximm slave]
    M_AXI_SG [aximm master] only if (C_INCLUDE_SG = 1)
    M_AXI [aximm master] only if (C_SINGLE_INTERFACE = 1)
    M_AXI_MM2S [aximm master] only if (C_INCLUDE_MM2S = 1 and (C_SINGLE_INTERFACE = 0))
    M_AXI_S2MM [aximm master] only if (C_INCLUDE_S2MM = 1 and (C_SINGLE_INTERFACE = 0))
    M_AXIS_MM2S [axis master] only if (C_INCLUDE_MM2S = 1)
    S_AXIS_S2MM [axis slave] only if (C_INCLUDE_S2MM = 1)
    M_AXIS_CNTRL [axis master] only if ((C_INCLUDE_MM2S = 1) and (C_SG_INCLUDE_STSCNTRL_STRM = 1))
    S_AXIS_STS [axis slave] only if ((C_INCLUDE_S2MM = 1) and (C_SG_INCLUDE_STSCNTRL_STRM = 1))
    AXI_RESETN [reset slave] pin axi_resetn
    MM2S_INTROUT [interrupt master] pin mm2s_introut only if C_INCLUDE_MM2S=1
    S2MM_INTROUT [interrupt master] pin s2mm_introut only if C_INCLUDE_S2MM=1
    M_AXI_SG_CLK [clock slave] pin m_axi_sg_aclk for M_AXI_SG only if C_INCLUDE_SG=1
    M_AXI_MM2S_CLK [clock slave] pin m_axi_mm2s_aclk for M_AXI_MM2S:M_AXIS_MM2S:M_AXIS_CNTRL only if C_INCLUDE_MM2S=1
    M_AXI_S2MM_CLK [clock slave] pin m_axi_s2mm_aclk for M_AXI_S2MM:S_AXIS_S2MM:S_AXIS_STS only if C_INCLUDE_S2MM=1
    S_AXI_LITE_ACLK [clock slave] pin s_axi_lite_aclk for S_AXI_LITE:M_AXI
    MM2S_PRMRY_RESET_OUT_N [reset master] pin mm2s_prmry_reset_out_n only if C_INCLUDE_MM2S=1
    S2MM_PRMRY_RESET_OUT_N [reset master] pin s2mm_prmry_reset_out_n only if C_INCLUDE_S2MM=1
    MM2S_CNTRL_RESET_OUT_N [reset master] pin mm2s_cntrl_reset_out_n only if ((C_INCLUDE_MM2S = 1) and (C_SG_INCLUDE_STSCNTRL_STRM = 1))
    S2MM_STS_RESET_OUT_N [reset master] pin s2mm_sts_reset_out_n only if ((C_INCLUDE_S2MM = 1) and (C_SG_INCLUDE_STSCNTRL_STRM = 1))
  other pins (get_bd_pins):
    axi_dma_tstvec out
```

## What was not checked
- Interactive browser/UI click-through of the Workflows step checkbox, Agents `IP pins up front` checkbox, and `Open in GTKWave` button launching the real GTKWave GUI.
