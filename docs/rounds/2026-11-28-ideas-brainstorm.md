# Agent Bench improvement ideas · 2026-11-28

Effort assumes one contributor using the current stack. S fits in one component with a focused test, M crosses components or needs tool-output fixtures, and L spans toolchains or projects. Value estimates weigh correctness first, then recurring engineer time. All proposals use repository code, local records, configured model servers, or tools already installed on the owner's machines.

## 1. Agent quality with local models

**A1. Show the exact tool signature on a failed call** · Effort S · Value high  
Problem — In `src/agent.ts`, a malformed call gets a specific error followed by generic protocol help. A model missing a required argument still has to find the right signature in its original prompt.  
Change — When the tool name resolves, format one corrected call skeleton from its active tool definition, including required keys and the body separator when applicable. Return it only on error and count whether the next attempt parses.

**A2. Find related files by symbol in the repo map** · Effort M · Value high  
Problem — `src/repo-map.ts` spends its character budget on recent files and then alphabetical paths. On a PyRPL register task the Python driver and RTL decoder can land far apart, even though both need editing.  
Change — Give `repo_map` an optional symbol or filename query. Rank matching paths and declarations before recent files, then show a few matching use sites with line numbers. Preserve the current budget and default ordering for an empty query.

## 2. FPGA workflow

**F1. Show which timing path got worse** · Effort M · Value high  
Problem — The timing retry in `workflows/vivado-feature.json` reports negative worst negative slack (WNS) and a slice of the report. The engineer still has to find the clock pair and endpoints before deciding what RTL to change.  
Change — Have the local Vivado timing step emit setup and hold slack, startpoint, endpoint and clock pair for the worst paths. Compare against a selected run for the same part, constraints and implementation stage. Keep new paths and unconstrained paths visible separately.

**F2. Review address changes before a bitstream build** · Effort M · Value high  
Problem — `workflows/bd-update.json` goes from BD validation to a build. A Tcl edit can produce a valid address map while moving a peripheral that existing RFSoC board software still addresses at its old offset.  
Change — After recreating the BD from Tcl, have Vivado list address space, segment, base and range in stable order. Diff it against the project's accepted map before the build, showing additions, moves and removals with old and new addresses.

**F3. Check achieved HLS initiation interval before co-simulation** · Effort M · Value high  
Problem — `workflows/hls-kernel.json` asks for a target initiation interval (II) and latency, yet a successful synthesis advances directly to co-simulation. A kernel can produce the right samples too slowly for its interface.  
Change — Let the project name a pipelined loop and its maximum II, plus an optional latency bound in cycles. Read that solution's synthesis report, show target and achieved values, and flag missing or exceeded bounds before the expensive co-simulation step.

**F4. Trace a Vitis application build to its hardware export** · Effort M · Value medium  
Problem — The Vitis starter in `src/starters/templates.ts` takes an XSA path, processor and OS. Replacing the XSA at the same path leaves an engineer comparing identically named hardware exports when debugging an application.  
Change — Record the XSA content hash, processor, domain and local tool version alongside each successful app build. Show which inputs changed since the last build and link the ELF to the hardware export it used.

**F5. Read an AXI stream as transfers** · Effort M · Value high  
Problem — The VCD tools in `src/wave/tools.ts` show signal changes. During backpressure, counting changes on the data bus does not tell the engineer which words the receiver accepted.  
Change — Allow clock, valid, ready and data signals to be selected from a local simulation. Return a bounded table of accepted transfers sampled at rising edges, with cycle, value and intervening stall length. Mark unknown control values explicitly and link each row to the wave cursor.

## 3. Editor and UI

**U1. Ask about selected lines** · Effort S · Value high  
Problem — The editor in `web/src/work/Editor.tsx` exposes save and change callbacks. Asking why one reset branch behaves a certain way means copying the code and explaining where it came from.  
Change — Add “Ask about selection” to put the relative path, line range and selected buffer text into a reviewable Work chat draft. Label unsaved text and leave sending to the engineer.

**U2. Reopen a named waveform view** · Effort S · Value medium  
Problem — `web/src/work/WaveView.tsx` initially selects the first four signals. Reviewing a second simulation of the same datapath means selecting the same buses and fixed-point formats again.  
Change — Save a named, project-local view with hierarchical signal names, order and radix settings. Restore it on another VCD, listing any missing signals so a hierarchy change is visible.

## 4. Reliability and safety

**R1. Preview checkpoint conflicts with later edits** · Effort M · Value high  
Problem — `src/checkpoints.ts` records the contents before a turn. If a person edits the same RTL file afterward, restoring that turn can replace work that the agent never authored.  
Change — Record the post-edit hash as well. Before restoring, compare each current file with its last checkpointed result and preview the files to restore, delete or resolve. For a conflict or an older checkpoint with unknown provenance, offer a diff and keep the current file by default.

**R2. Mark checks that predate the last edit** · Effort S · Value high  
Problem — `src/walkthrough.ts` lists check outcomes and file edits separately. A passing simulation followed by another RTL edit can look like verification of the final design.  
Change — Use the existing event order to label each check followed by a successful source edit as “ran before last edit,” with the changed path. A later rerun gets its own result. Treat this as an ordering fact even when the dependency relationship is unknown.

## 5. Evaluation and measurement

**E1. Count paired wins and losses per model** · Effort S · Value high  
Problem — The raw-versus-harness table in `examples/eval/src/report/analyze.ts` subtracts suite totals. A net gain of one could mean one new pass or six new passes and five regressions. Those outcomes warrant different prompt decisions.  
Change — For two selected runs, pair verdicts by suite, split, model/server, task and attempt. Count both passed, both failed and each direction of change. List unmatched or skipped records outside the denominator and keep held-out reporting aggregate.

**E2. Measure the human time needed to accept a project change** · Effort S · Value medium  
Problem — `examples/eval/src/project-tasks.ts` records verdict and elapsed run time. A passing PyRPL change can still take ten minutes to review if the engineer has to locate the matching driver or reproduce the check.  
Change — Add an optional local review record for a fixed set of dev tasks with active review minutes, correction turns and accepted or abandoned outcome. Compare the same starting revision and checklist on each model. Report hidden-check pass rate alongside median review time and the count of abandoned changes.

## 6. Code health for newcomers

**C1. Refer to project commands by name in workflow JSON** · Effort M · Value high  
Problem — `workflows/hls-kernel.json` repeats inline Node programs to load and launch project commands. A newcomer adding a co-simulation step must understand JSON escaping, process exit handling and FPGA commands at once.  
Change — Support a command-step reference such as `"projectCommand": "cosim"`. Resolve it through the existing project configuration and workflow runner, preserving streaming, timeouts and retry rules. Migrate the plain wrappers first and retain argv steps for custom checks.

**C2. Give diagnostic parsing a shared home** · Effort S · Value medium  
Problem — `src/project-tools.ts` imports the Problems parser from `web/src/work/problems.ts`. Someone adding an HLS diagnostic to the backend has to discover that the rule lives under the React app.  
Change — Move the pure parser and diagnostic type into the shared source tree. Point the panel and project tools at that module and put one representative vendor log line beside each expected parsing result.

## Top 10 by value for effort

Within an effort tier, priority goes to changes that prevent an incorrect conclusion or save repeated work. Among medium-effort changes, the order reflects how often the decision arises and how costly it is to get wrong.

1. **E1 · Paired wins and losses.** Existing task records can reveal a regression hidden by an aggregate gain.
2. **R2 · Checks after the last edit.** Event ordering answers an immediate review question without another simulation.
3. **A1 · Exact tool signature on error.** A short, targeted retry can recover an expensive local-model turn.
4. **U1 · Ask about selected lines.** A small editor action removes repeated copying and ambiguity about the source.
5. **R1 · Checkpoint conflict preview.** Preserving a person's later edit can save work that a rerun cannot reconstruct.
6. **F2 · BD address-map review.** A moved peripheral is cheap to inspect before implementation and costly to diagnose at board bring-up.
7. **F1 · Timing path comparison.** Engineers can choose the next edit from measured path data before paying for another implementation run.
8. **A2 · Symbol queries in the repo map.** The same bounded tool becomes more useful across existing HDL repositories.
9. **F3 · HLS initiation interval check.** A missed throughput target becomes visible before co-simulation and IP export.
10. **C1 · Named project commands.** One readable reference reduces the cost of authoring and reviewing every subsequent FPGA workflow.

**I would do E1 first.** Start with two saved dev runs from the same model and verify the four counts against their task records. That yields a baseline for trying A1 or A2 on gpt-oss-120b and Qwen independently, with a concrete way to see when a gain on one task costs a previously passing design.
