# Workflow tutorial: counter

Made by the Workflow tutorial in Agent Bench.

- `counter.v`: written by the agent (step 1 of the workflow).
- `tb_counter.v`: a ready testbench. It prints PASS, or FAIL lines, and is protected from edits.
- `project.json`: the `sim` command the workflow runs (needs Icarus Verilog: iverilog and vvp). It also saves the output in `sim.log`.

The counter: module `counter`, ports `clk`, `rst` (synchronous, active high), `en`, and an 8-bit output `q`.
On a rising clock edge: if `rst` is 1, `q` becomes 0; else if `en` is 1, `q` counts up by 1 (255 wraps to 0).

## Usage
To run the simulation, execute the "Simulate the counter" project command from Agent Bench.
