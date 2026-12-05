# Harness against raw: full VerilogEval in the app, 2026-12-04

The first full run of all 156 VerilogEval problems from the Evals tab (Model quality) of the Linux `--with-evals` desktop build, on the office LM Studio server. It started at 2026-12-04 14:32 UTC.

## Result

| | Correct | Wrong | Pass rate |
|---|---|---|---|
| Harness | 123 | 33 | 78.8% |
| Raw | 118 | 38 | 75.6% |

The harness passed **5 more problems** than the raw model, **+3.2 points**.

## What was compared

- **Workflow:** `verilog-compare` ("VerilogEval: harness against raw"), one repeat, 300 seconds per problem for each side.
- **Harness:** the Agent Bench `fpga` agent ([agents/fpga](../../agents/fpga/prompt.md)). It gets `spec.md`, writes `rtl/TopModule.sv`, and compiles and fixes it with its tools (compile, read and write files, Verilog skills, a verifier helper, up to 40 turns).
- **Raw:** the same model on the same server answers once with VerilogEval's own spec-to-rtl prompt. There are no tools, no compile and no retry.
- **Judge:** the same for both sides. Icarus compiles the answer with the hidden `ProbXXX_test.sv` and `ProbXXX_ref.sv` and simulates it. Only `Mismatches: 0` counts as PASS. Neither side ever sees the test.

Because the model, problems, time limit and judge are the same, the 5-problem gap is what the harness adds. Raw has no feedback, so an answer that doesn't compile is final. The harness compiles every edit and fixes errors before it finishes. It still can't see the hidden test, so a design that compiles but behaves wrongly fails on both sides.

## Notes

- The model was the one selected in the top bar when the run started. The run's `summary.json` records it, and the detail below includes it.
- The app was built before commit `3f17237`, so this run had no Files section yet. The run folder keeps every problem's RTL, judge logs and raw reply.
- One problem shows a harness COMPILE_ERROR even though the agent's own compile passed. Its design probably compiled on its own but broke when compiled with the hidden testbench (for example a port name or width). The judge's `compile.log` for that problem shows why.

## Detail

On the server, generate the split into dev and held-out problems, the problems only one side passed, and the per-problem table:

```bash
node examples/eval/scripts/app_run_summary.mjs "$HOME/.config/Agent Bench/runs/verilog-eval-app/2026-12-04T14-32-46-738Z-6d46f9d9-5411-4635-8177-94f77fc0173f" >> docs/rounds/2026-12-04-verilog-compare-full.md
```
