# Empty factory project (any FPGA board)

A board-neutral starting point. The placeholders compile and simulate as shipped. Implementation fails until you set the part.

1. **Copy the folder** to a private location, for example `Copy-Item -Recurse examples/factory/template D:\work\my-board`.
2. **Put your files in place.**
   - `board/`: your constraints in `board.xdc` (pins, clock) and the wrapper `top.sv` (clock buffer, synchronizers, ports).
   - `rtl/`: your sources. Start from `top_core.sv` and add more `.sv` files; the simulator and Vivado read every `rtl/*.sv` and `board/*.sv`.
   - `checks/`: your benches as `checks/<name>_tb.sv` (module name equals the file name). Print `FAIL: ...` on any mismatch. Edit `checks/build.tcl`: replace `<PART>` and `<TOP>`.
3. **Fill in** `TASK.md` (Change, Keep unchanged, Board facts with sources, Done when) and the requirement text in `factory/goal.json`. `project.json` reads the part from `checks/build.tcl` as a fact. If the wrapper uses vendor primitives (IBUFDS), Icarus cannot simulate them: keep them in a thin outer file or add a small stub module in `checks/`.
4. **Positive control.** Before any task, run `node checks/simulate.mjs` (needs `iverilog` and `vvp` on PATH, or `FACTORY_IVERILOG` / `FACTORY_VVP`), then `node checks/implementation.mjs` with `FACTORY_VIVADO` set. Both must pass on your unmodified design.
5. **Run** (PowerShell, from the repository root):
   ```powershell
   $env:FACTORY_VIVADO = 'C:/AMDDesignTools/2025.2/Vivado/bin/vivado.bat'
   npm run workflow -- --workflow D:\work\my-board\workflow.json --folder D:\work\my-board --task-file D:\work\my-board\TASK.md
   ```
   The mode is `checkpointed`, so the run pauses to ask when a fact is missing. The judge is the project's own checks; a result counts only if both pass on the published revision.
6. **Simple first tasks**, easiest first (sim = Icarus only, viv = also Vivado timing):

   | # | Task | Proof |
   |---|------|-------|
   | 1 | Change a counter width or parameter value | sim: bench checks the new rollover value |
   | 2 | Add a read-only version/ID register with a fixed value | sim: bench reads the constant |
   | 3 | Add a status counter register (counts events, saturates) | sim: bench pulses the event and reads the count |
   | 4 | Add a two-flop reset synchronizer | sim: bench shows reset releases two clocks after deassert; viv: timing passes |
   | 5 | Add a pulse stretcher or debounce on an input | sim: bench shows short glitches ignored, steady input passes |
   | 6 | Connect an existing signal to an LED/output pin in the wrapper | viv: build and timing pass, plus a sim check of the wrapper |

   Tasks 1 to 5 need only simulation to prove behavior; run Vivado after them to confirm timing. Task 6 changes pins, so only Vivado proves the connection is legal.
