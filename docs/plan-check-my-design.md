# Plan: check my own design (no AI, AI explains, or AI fixes)

## Context
The user often writes the RTL themselves, or already has it. They want a workflow that just runs the checks on their files: simulation, then synthesis, then timing. When a check fails, they choose what happens:

| Choice | When a check fails | Can AI change files? |
|---|---|---|
| A. Tell me | The run stops and shows the error | No: there is no AI step |
| B. AI explains | AI reads the error and the files, writes the likely cause and a suggested fix, then pauses | No: read-only tools, and every file is locked |
| C. AI fixes | AI makes the smallest fix, then the checks run again (up to 3 rounds) | Yes; tick "Pause for me after this step" to look at each fix first |

Agent Bench can already do all of this with workflows:
- command steps run tools;
- agent steps can be limited to some tools and lock files;
- "If it fails, go back to…" makes a loop.

Two things are missing:
1. **Ready-made workflows**, so the user can pick one instead of building it by hand.
2. **A step setting "Run only after a check fails".** Today an AI step at the top of a loop also runs once at the very start, before anything has failed: a wasted model reply, and confusing.

Rule followed: keep it simple and reuse what exists. No new screens, no new step types, no change to agents.

Correction recorded: workflow agent steps do not ask before edits (only the chat does). The existing way to review an AI fix in a workflow is the step's "Pause for me after this step".

## Change 1: step setting "Run only after a check fails"
- **`src/shared/api.ts`:** `StepBase` gains `afterFailure?: boolean`, documented as "Run only when a later check failed and sent the run back here; skipped otherwise".
- **`src/workflow.ts`, `runOneStep`:**
  - If `step.afterFailure` and no check failure is pending (the existing `failure` variable), mark the step `skipped` with the text "Skipped: nothing has failed yet." and move on, as if it passed.
  - When a check fails and `onFail` goes back to it, `failure` is set, so the step runs and gets the failure text, as agent steps already do.
- **`validateWorkflow`:**
  - an `afterFailure` step that no `onFail.goTo` points at is a problem: "Step X only runs after a check fails, but no step goes back to it.";
  - `afterFailure` together with `once` is a problem.
- **Workflows screen** (`web/src/workflows/StepCard.tsx`):
  - a checkbox next to the existing "Pause for me after this step" and "Run only once…": **"Run only after a check fails"**;
  - the step's summary line shows "· runs only after a failure".
- **Tests** (`test/workflow.test.ts`):
  - skipped when nothing failed;
  - runs with the failure text after a check fails and goes back;
  - both validation problems;
  - the existing flows are unchanged.

## Change 2: three ready workflows in `workflows/`
All three use the project's own `sim`, `synth` and `timing` commands from `project.json` (the names the project template already uses), so they work on any project that has them.

1. **`check-design.json`**, "Check my design — tell me if it fails":
   - steps: `sim`, `synth`, `timing` (command steps, `projectCommand`), no `onFail`;
   - the first failure stops the run and shows the output and the evidence card.
2. **`check-design-explain.json`**, "Check my design — AI explains a failure":
   - step 1, `explain` (agent `fpga`):
     - `afterFailure: true`, `pause: true`;
     - `tools: ["read_file","repo_map","trace_drivers","ip_params","ip_pins"]`;
     - `protect: ["./"]` (every file locked);
     - task: "Do not change any file. A check failed (its output is below). Read the output and the design, then report: what failed, the most likely cause with file and line, and the smallest fix you suggest. Keep it short.";
   - steps `sim`, `synth`, `timing`, each with `onFail: { goTo: "explain", maxRounds: 1 }`;
   - after the explanation the run pauses. The user reads it, then fixes the code themselves and presses Continue (the checks run again), or stops.
3. **`check-design-fix.json`**, "Check my design — AI fixes a failure":
   - step 1, `fix` (agent `fpga`):
     - `afterFailure: true`;
     - task: "The design is written by the user. Do not rewrite it. Make the smallest change that fixes the failed check below, keep the module ports and the testbench unchanged, then stop.";
     - `protect` lists the testbench and constraint folders as variables with defaults (`vars.tb = "tb/"`, `vars.constraints = "constraints/"`), editable in the workflow;
   - steps `sim` (`onFail` → `fix`, 3 rounds), `synth` (→ `fix`, 2 rounds), `timing` (→ `fix`, 2 rounds);
   - the description says: tick "Pause for me after this step" on `fix` to review each change before the checks rerun.
- All three are validated by `validateWorkflow`. A test loads all three and checks they are valid and their steps are as described.

## Change 3: guide
- **`docs/HOWTO.md`:** a short section "Run checks on your own code":
  - the three workflows and when to use each;
  - the `project.json` commands they need (`sim`, `synth`, `timing`), with the example from the project template;
  - that `timing` should exit with an error when timing fails, for example the Tcl script exits 1 on negative WNS.
- **In-app Help** (`web/src/guide/HelpScreen.tsx`): one line pointing to the three workflows.

## How the work is done
- **agy builds** changes 1 to 3 from one brief and does not commit.
- **The main session:**
  - reviews the diff, runs the tests and both type checks;
  - checks in the desktop app;
  - commits each change separately with what / why / decisions / how checked;
  - pushes to master.

## Verification (main session, on this laptop)
- **Unit tests and the full suite.**
- **A real test project** in the scratchpad, made from the timing practice task "logic-depth": RTL plus testbench plus a 2.0 ns clock constraint on the licence-free part `xcku3p-ffva676-1-e`. Its `project.json` has:
  - `sim` with Icarus;
  - `synth` and `timing` with Vivado 2025.2 batch Tcl, where the timing script exits 1 when WNS < 0.
  
  The starting design misses timing (WNS about −0.2 ns), so `timing` fails.
- **In the desktop app,** with local Gemma:
  - **A:** the run stops at timing with the report; no AI step ran.
  - **B:** `explain` is "Skipped" at the start, runs after the timing failure, writes an explanation, changes no file, and the run pauses.
  - **C:** `fix` is skipped at the start, runs after the timing failure, changes the RTL, and the checks run again. It either passes or stops after 2 rounds (Gemma may not manage the fix; the loop working is what is checked).
  - Screenshots of each.
- **Not provable here:** the private target RFSoC board flow (licence expired).

## Follow-up plan for failure evidence and focused repairs

1. Capture the first simulator or synthesis diagnostic on the check attempt. When the tool reports a line in a project file, show **Open source** on that attempt and keep the command output available below it. A mismatch without a reported source location still shows the original message.
2. Give the recovery agent the same diagnostic, a short excerpt around the reported line, and the last three attempt summaries. Keep the existing check authoritative. Record a bounded diff for built-in file edits and keep the failed and passing attempts available for comparison.

The integration test uses Icarus to produce a real failing SystemVerilog assertion. A scripted model fixes one RTL line. The test checks the failure brief, saved diagnostic, saved repair diff, and passing simulation on rerun.
