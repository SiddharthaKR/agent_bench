# Ideas group C: FPGA workflow

Read `briefs/idea-common.md`. Notes letter `c`. Other builders own E1, R2, A1, A2 (group A) and U1, R1 (group B).

Do **C1 first**, then use it in the others.
- **C1** Workflow command steps may say `"projectCommand": "<name>"` instead of an inline command (`src/workflow.ts`, workflow types and validator, workflow editor UI if it edits command steps). Resolve through `project.json`; keep streaming, timeouts, onFail. Migrate the plain wrappers in shipped `workflows/*.json`.
- **F1** Timing path comparison: a Vivado Tcl step/script emits worst setup and hold paths (slack, start, end, clock pair) as JSON; a pure parser + compare against a saved earlier run; show new/worse/unconstrained paths in the step output (`workflows/vivado-feature.json`, starter command presets, new `src/fpga/timing-paths.ts` or similar).
- **F2** Block design address map review: after recreating the BD, Vivado lists address segments in stable order; diff against an accepted map file in the project; show added/moved/removed before the build (`workflows/bd-update.json`, Tcl, parser + diff module).
- **F3** HLS II check: project names a loop and its max II (+ optional latency bound); parse the HLS synthesis report (csynth.xml or .rpt) and fail before co-simulation if exceeded (`workflows/hls-kernel.json`, parser module).
Vivado/Vitis are not on this machine: test parsers with realistic sample report files you write as fixtures, and say in notes that the Tcl was not run.
