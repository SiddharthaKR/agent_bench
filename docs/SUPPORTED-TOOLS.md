# Supported Tools

Verified on **2026-12-03** at commit `e415094` (Windows development laptop).

## Tool Matrix

| Tool | Windows Laptop Version | How the App Finds It | Version Policy | Windows Status | Linux Target Status |
|---|---|---|---|---|---|
| Node.js | `v24.21.0` | `PATH` (`scripts/linux/setup.sh` checks `engines.node`) | Min `>=22.19.0` (`package.json`); known-good `24.21.0` | Verified | NOT VERIFIED |
| npm | `11.19.0` | `PATH` (`scripts/linux/setup.sh` checks `npm`) | Bundled with Node `>=22.19.0`; known-good `11.19.0` | Verified | NOT VERIFIED |
| Icarus Verilog (`iverilog` / `vvp`) | `12.0 (devel) (s20150603-1539-g2693dd32b)` (`C:\iverilog\bin\iverilog.exe`) | `commands.compile` / `commands.simulate` (`config.json`); `withIcarusOnPath` (`desktop/icarus-path.mjs`) checks `PATH`, then `C:\iverilog\bin` / `%ProgramFiles%` (Win) or `/usr/local/bin`, `/opt/iverilog/bin`, `/snap/bin` (Linux); `scripts/linux/setup.sh` checks `PATH` | Known-good `12.0` (`-g2012` SystemVerilog support required by default `compile` / `quality` commands) | Verified | NOT VERIFIED |
| Verilator | `NOT INSTALLED` (`verilator --version` errored) | `commands.lint` (`config.json`), invoked by `src/tools/quality.ts` (`PATH` or `config.local.json` override); `scripts/linux/setup.sh` checks `PATH` | Optional lint (`--lint-only -Wall`); no pinned minimum in code | Not verified | NOT VERIFIED |
| Vivado | `v2025.2 (64-bit)` (SW Build `6299465`, `C:\AMDDesignTools\2025.2\Vivado\bin\vivado.bat`) | `findVivadoRoot` (`src/tools/ip/discovery.ts`) checks `vivado.root`, `XILINX_VIVADO`, `PATH`, then newest under `C:/AMDDesignTools`, `C:/Xilinx`, `/tools/Xilinx`, `/opt/Xilinx`; batch Tcl (`src/command-presets.ts`) uses `PATH` (augmented on Linux desktop by `desktop/icarus-path.mjs`); `setup.sh` checks `PATH` and `settings64.sh` | Known-good `2025.2` (IP catalog, batch Tcl, `xvlog` / `xsim`) | Verified (see licensing) | NOT VERIFIED |
| Vitis HLS | `2025.2` unified CLI present (`C:\AMDDesignTools\2025.2\Vitis\bin\vitis-run.bat` exists; `vitis_hls.bat` absent; not executed) | `PATH` only (`vitis_hls` in `src/command-presets.ts` and `src/project.ts`; `vitis_hls` and `vitis-run --mode hls` in `src/starters/templates.ts`; log digest in `src/tools/xilinx_digest.ts`); no auto-discovery | Classic `vitis_hls` or unified `vitis-run --mode hls` (2023.2+); report parsing tested on fixtures only | Not verified | NOT VERIFIED |

## Notes

- **Linux target machines:** Status is `NOT VERIFIED` for all tools. Per `HANDOFF.md` and `docs/rounds/2026-11-30-linux-setup.md`, `scripts/linux/setup.sh` and `scripts/linux/build-desktop.sh` have not yet been run on the target Linux hosts (only `setup.sh --check` under Git Bash on Windows was tested).
- **Verilator & Yosys:** Quality lint checks (`src/tools/quality.ts`) skip tools that are not found. Prior Windows runs used WSL wrappers in `config.local.json` (`docs/rounds/2026-11-23-autoresearch.md`); native Windows Verilator is not installed.
- **Licensing:** Synthesis works locally only for licence-free devices; the private target RFSoC device licence is currently expired.
- **Vitis HLS invocation:** `src/command-presets.ts` defaults to `vitis_hls -f`, whereas `src/starters/templates.ts` provides both classic `vitis_hls` and unified `vitis-run --mode hls` commands (2025.2 provides `vitis-run.bat` without `vitis_hls.bat`).
