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
| Vitis HLS | `2025.2` unified CLI (`C:AMDDesignTools5.2Vitisinitis-run.bat` and `v++.bat`; `vitis_hls.bat` absent), executed 2026-12-03 for csim, csynth (`v++ -c --mode hls`), cosim and package on part `xcku3p-ffva676-1-e` | `src/fpga/hls-flow.ts` `findVitisBin` (`VITIS_BIN`, `PATH`, then newest under `C:/AMDDesignTools`, `C:/Xilinx`, `/tools/Xilinx`, `/opt/Xilinx`); Tcl presets use `vitis_hls -f` when on `PATH`, else `vitis-run --mode hls --tcl` (`chooseHlsLauncher`, `src/command-presets.ts`) | Unified `hls_config.cfg` flow with `vitis-run --mode hls --csim/--cosim/--package` and `v++ -c --mode hls`; csynth report parsed from `csynth.xml` | Verified on Windows (3 held-out tasks, `examples/eval/test/hls-references.test.ts`) | NOT VERIFIED on Linux |

## Notes

- **Linux target machines:** Status is `NOT VERIFIED` for all tools. Per `HANDOFF.md` and `docs/rounds/2026-11-30-linux-setup.md`, `scripts/linux/setup.sh` and `scripts/linux/build-desktop.sh` have not yet been run on the target Linux hosts (only `setup.sh --check` under Git Bash on Windows was tested).
- **Verilator & Yosys:** Quality lint checks (`src/tools/quality.ts`) skip tools that are not found. Prior Windows runs used WSL wrappers in `config.local.json` (`docs/rounds/2026-11-23-autoresearch.md`); native Windows Verilator is not installed.
- **Licensing:** Synthesis works locally only for licence-free devices; the private target RFSoC device licence is currently expired.
- **Vitis HLS invocation:** the Tcl presets now pick `vitis-run --mode hls --tcl` when `vitis_hls` is not on `PATH` (verified: a classic open_project/csim_design script runs under `vitis-run --mode hls --tcl` in 2025.2); the evidence flow always uses the unified `hls_config.cfg` commands.
