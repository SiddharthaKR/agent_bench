# FPGA factory example

The four-bit counter initially increments whenever `valid` is high. The task changes it to count transfers accepted with both `valid` and `ready` high. The baseline exercises reset, free-running transfers, idle cycles and wraparound. The acceptance bench also stalls the stream. It detects an extra count in the original design.

Install Icarus Verilog with `iverilog` and `vvp` available and configure a model server in Agent Bench. From the repository root, run:

```sh
npm run workflow -- --workflow workflows/fpga-factory.json --folder examples/factory/stream-counter --task-file examples/factory/stream-counter/TASK.md --server local
```

The factory works in a candidate copy. After the survey and baseline, review the plan at the checkpoint. The RTL worker and independent testbench worker have separate outputs. The project checks compile and simulate the candidate RTL against both the original regression and the handshake requirement, then run the worker's bench. All three must pass on the final revision.

Add `--factory-mode yolo` for an unattended run. The CLI prints the run ID and candidate folder. Resume a saved factory run with `npm run workflow -- --resume <run-id>`. An interrupted command resumes in its original round. A failed check with a declared repair step resumes from that step in a fresh round and includes the saved diagnostic. Verified snapshots are published under `runs/factory/<run-id>/promoted/`. The Workflows screen shows the evidence and attempts. Open a finished run in history to attach a board result or engineering correction to its exact revision.

To configure takeover on another server, add the backup server ID to `factory.servers` in the project's `project.json`. Agent Bench must have that server configured. Two profiles that use the same endpoint share the same capacity. `factory.wallSeconds` and `factory.maxAttempts` bound the run and each takeover ladder.

When adapting the workflow to a Vivado project, point its output ports at the files each agent may edit and map the goal to executable acceptance checks. Factory checks use project-owned `node checks/<driver>.mjs` drivers with literal arguments. Those drivers are trusted project code and should use a build directory such as `.build/` for generated artifacts. The factory keeps physical-board results in the run's observations.

For a repeatable demonstration using scripted worker responses and the real simulator:

```sh
npm test -- test/factory-example.test.ts
```

This test deliberately retains the faulty implementation on the first attempt. The protected simulation rejects it. The second attempt fixes the handshake and must pass the same simulation. The integration test skips when Icarus is unavailable.
