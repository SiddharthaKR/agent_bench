# Daily FPGA workflow trial

**Check RTL against reference vectors** runs the project's vector generator, linter, and self-checking simulation in order. The workflow uses the project commands and their configured time limits. The CLI shows the command result beneath the corresponding step.

## Reproduce with your own project

Set `golden`, `lint`, and `sim` in the project folder's `project.json`. For a project that exposes its checks through the local FPGA factory CLI, the command mapping looks like this. Replace `<capture-module>` and use the Python executable configured for your installation.

```json
{
  "cloudPolicy": "never",
  "commands": {
    "golden": { "run": "python -m fab gate <capture-module> golden", "seconds": 90, "exitCodeOnly": true },
    "lint": { "run": "python -m fab gate <capture-module> lint", "seconds": 90, "exitCodeOnly": true },
    "sim": { "run": "python -m fab gate <capture-module> unit_sim", "seconds": 180, "exitCodeOnly": true }
  }
}
```

Select the workflow in Agent Bench or run it from the Harness checkout.

```powershell
npm run workflow -- --workflow workflows/check-rtl-vectors.json --folder "<project folder>" --task "Verify capture RTL"
```

The factory gates return a nonzero exit code when a check fails and emit JSON with fields such as `"failed": []` on success. This command configuration uses the gate exit code as the verdict. The workflow still fails on a timeout or unsuccessful launch.

## Local proof

The trial used Vivado Simulator 2025.2, the existing capture RTL, its golden model, and its SystemVerilog testbench. All runs used an isolated copy. The fault injection forced the output AXI4-Stream frame-end signal low. The testbench and reference vectors were kept intact. The original RTL was restored byte-for-byte afterward.

| Check | Expected result | Observed result |
| --- | --- | --- |
| Original capture RTL, Agent Bench | Pass | 8/8 cases passed, workflow exit 0 |
| Missing `TLAST`, direct simulation gate | Fail | 0/8 cases passed, gate exit 1 |
| Missing `TLAST`, Agent Bench | Fail at simulation | Vectors and lint passed, 0/8 cases passed in simulation, workflow exit 1 |
| Restored capture RTL, Agent Bench | Pass | 8/8 cases passed, workflow exit 0 |

Both fault runs reported that beat 4 in the full-rate input case had `last=0` when `last=1` was expected. The first failure appeared directly under the failed simulation step in the CLI. Full per-case simulator logs, gate records, and transcripts are in the local ignored `runs/fpga-daily-proof/evidence` directory.

This trial establishes a repeatable regression check for the capture RTL and its stream framing. Block-design integration with the loopback, implementation timing, physical DDR readback, and AI repair remain outside the proof. The single pass/fail/recovery trial measures agreement with the direct gate and provides no comparative debugging-time estimate.
