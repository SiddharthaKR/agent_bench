# Brief: Vivado log digest, and compile after every edit

Read `AGENTS.md` (if present) and `briefs/common.md` first. Work in this folder on the current branch. Do not run git commands; the reviewer commits after review. The decisions below were approved by the owner; do not change them. Anything still unclear goes under "Decisions to confirm" in the round notes, with the smallest choice taken.

TDD: write each test first, see it fail, then code. No new packages. Never touch `workflows/workflow-1.json`, `workflows/tutorial-counter.json`, `config.local.json`, `autoresearch/`, `workflow-tutorial/`.

Follow the pattern of the IP-pins switch added in commit 999d77d (`src/tools/ip/settings.ts`, Agents screen checkbox, workflow step switch in `web/src/workflows/StepCard.tsx`, `src/workflow-settings.ts`), so the two switches look and work the same way.

## Part 1: Compile after every edit (approved: project compile)

- When the agent saves a `.v`, `.sv` or `.vh` file with `write_file` or `replace_lines` (and any other file-writing tool), run the same compile the `compile` tool runs (`src/tools/compile.ts`: Icarus, or the project's configured compile command) on the design, and append its result to the save reply: `Compile: PASS` or the first errors with the existing line hints, kept short (the compile tool's own trimming).
- Not for testbench-only saves when the design is not yet written; if there is nothing to compile, add nothing.
- Switches: per agent, "Compile after every edit" on the Agents screen, saved in `agent.json` (default on for `fpga`, off for others); per workflow agent step, "Allow compile after edit" (`compileAfterEdit: false` turns it off for that step).
- Make sure the existing rule "a run cannot end on a design that was never compiled" counts these compiles.
- Record it in the trace like any tool result, so eval reports show it.

## Part 2: Vivado log digest (approved: Xilinx tools only)

- Applies to command output (`src/tools/exec.ts` and the project command tools) when the command or its output is a Xilinx tool: `vivado`, `vitis`, `vitis_hls`, `v++`, `xsim`, `xelab`, `xvlog`, `xvhdl`, `xsct`, `xsdb`, or `make`/scripts whose output contains Vivado banners or `ERROR: [` / `CRITICAL WARNING: [` style messages.
- Only when the output is longer than today's trimming limit. Short output is unchanged.
- Save the full output to `.agentbench/logs/<tool>-<timestamp>.log` inside the open folder (create it; look at where the app already keeps per-project files and use the same place if one exists).
- Return: one header line (exit code, log path, counts of ERROR / CRITICAL WARNING / WARNING), then each `ERROR:`, `CRITICAL WARNING:`, failed assertion (`Assertion`, `$error`, `$fatal`, `FAIL`), and the timing lines (`WNS`, `TNS`, `WHS`, `THS`, `Timing constraints are not met`) with 2 lines before and 3 after, duplicates (same message ID and text) collapsed with a count, capped at about 60 lines; then the last 10 lines of the log. If no such lines are found, fall back to today's last-lines trimming plus the log path.
- Global switch in the gear settings (`web/src/settings.tsx`): "Vivado log digest", default on. When off, today's behaviour.
- Test with realistic sample logs written by hand in `test/fixtures/xilinx-logs/` (a synth log with critical warnings, an impl log with negative WNS, an xsim log with an assertion failure, an xvlog log with a syntax error).

## Docs

Update `docs/GUIDE.md` and `web/src/guide/steps.ts` together, and `docs/HOWTO.md` where it describes command output.

## Checks before finishing

`npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, and `npx.cmd vitest run --testTimeout=60000 --hookTimeout=60000` with `C:/iverilog/bin` on PATH. If Vivado is on this PC (`C:/AMDDesignTools/2025.2`), run `xvlog` on a file with a deliberate syntax error through the command tool and paste the digest into the notes.

Round notes: `docs/rounds/2026-11-29-digest-editcheck.md` (what was built, decisions to confirm, checks, what was not checked).
