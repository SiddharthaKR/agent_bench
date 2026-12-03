# Editable workflow graphs for Agent Bench

## Goal

Let an FPGA developer describe a workflow in plain language or assemble it manually, inspect what each step can do, and reuse it across projects. Graph and Steps are two views of the same saved workflow. The graph should show what is running, what is waiting, and what evidence is required to finish.

SystemVerilog is the first implementation and verification target. The first real project trial is capture-only ADC to DDR on the private RFSoC flow. PyRPL-style mixed Python and RTL is the next project class. Use this PC for development and mechanical verification. Use the intended Qwen 3.7-class open models when server access returns to measure daily usefulness. Gemma can supply local smoke tests.

## Starting point

Agent Bench already has saved workflow JSON, starter templates, a Steps editor, Draft with AI, and a graph strip with retry arcs and step status. The engine supports agents, commands, pauses, bounded retries, and parallel groups. A parallel group runs consecutive steps together and joins before the next step. Agents in one group require different configured servers. The Office Knowledge agent provides a retrieval entry point where a connector is configured. Existing check-only, explain, and fix work is a candidate for reuse once it lands and is verified.

The first design decision is to extend the existing graph and editor. Keep their execution semantics and saved workflows compatible. Add richer dependencies when a recurring workflow needs execution beyond the current grouping model.

## What the developer sees

1. Start from **New workflow**, a starter, or **Draft with AI**. Keep the original request alongside the draft so edits and agent handoffs can be checked against it. Show any newly proposed commands or capabilities before saving or running.
2. Switch between **Graph** and **Steps** without losing the draft. Select a node to edit its task, agent, permissions, budget, or command. Add nodes, change their order, group parallel steps, or set a failure loop. For the first release, connectors represent ordering, group joins, and bounded failure returns supported by the current engine.
3. Run **Check workflow** and fix any problems at the affected node or connection. Show errors that block a run and warnings that need review. Offer a clear reason when a connection is unavailable.
4. Run the workflow. Each node shows its status, time, and the reason it is waiting. Click a node to see its files, actual commands, first actionable diagnostic, and links to logs or reports. On a retry, show which attempt ran and which later checks must run again.
5. Save the workflow as a reusable template with named project inputs. Bind those inputs when using it in a new project. Prompt changes update a reviewable draft. They are applied only when the user accepts them.

## Nodes, inputs, and authority

| Node | Settings and evidence |
|---|---|
| Agent | Task, agent and model server, read and write scope, tools, time or turn limit, retry budget, and files changed. |
| Tool or command | Project command or tool, input paths, command arguments, timeout, expected outcome, output paths, and log. |
| Human review | The diff or evidence to inspect, approval or requested changes, and where the workflow resumes. Initially use the existing pause and review mechanisms. |
| Knowledge lookup | Approved source, question, timeout, returned excerpts or references, and a specific outcome such as found, empty, unavailable, or skipped. |

Keep execution order, artifact bindings, and permissions distinct. An execution connection says when a node can start. An artifact binding says which exact result it uses. A read or write permission applies through the execution tools regardless of how the node was reached. A simulator may consume a design and a testbench without allowing either agent to change the other's files.

Start artifact bindings with a few named types covering HDL sources, HDL testbenches, simulation logs, and verification reports. Resolve project-relative paths and check required inputs, types, and declared write collisions before execution. For a file produced during the run, validate its declaration up front and check its presence and type before the consumer starts. Record which attempt produced it. Commands must use the same workspace boundaries as their node, or require the existing explicit command approval. A path or file type check establishes a usable connection. Simulation, synthesis, timing tools, and hardware checks supply engineering evidence.

## Goal loops and branches

Use an observed result as the goal. For a repair loop, an example is that the ADC capture test and the original loopback regression both pass on the same candidate.

1. Build or edit the candidate and run the configured check.
2. On a passing result, continue after the loop. On an eligible functional failure, send the diagnostic to the repair step and rerun the affected checks.
3. Apply a maximum number of attempts and a total time budget. Cancel or stop on an unavailable tool, an invalid configuration, or no progress under the configured rule. Retain the latest diff and logs when the loop stops.
4. When the goal needs board evidence, show **Needs human verification** until the test result is recorded. Preserve separate statuses for a successful edit, a verified result, and a check that did not run.

The existing failure retry is the first graph loop. A later goal node can support pass, retry, or pause decisions based on multiple checks. Optimization loops can additionally retain the best passing candidate under an explicit timing or resource target and a functional regression gate. Keep ordinary dependency connections acyclic. Represent retries as an explicit bounded operation with its own attempt history.

## Knowledge lookup policy

Offer three settings on eligible nodes. **Off** is the default. **When needed** allows the node to request a lookup from selected sources when project evidence is insufficient. The reason and query appear in the run, and the result includes a reference. **Always** makes retrieval a visible prerequisite when every run needs the same information.

The original paragraph can propose a policy such as “Use local project files first. If you cannot establish the IP parameter, consult the approved knowledge source and cite it. If the evidence is insufficient, pause.” Show that policy on the affected node. Reuse the existing knowledge agent where configured. External connectors need their own configured scope and approval behavior. Treat retrieved content as evidence and preserve the original instructions and permissions across the handoff.

## Delivery sequence and acceptance

| Phase | Deliverable | Acceptance on this PC |
|---|---|---|
| 0. Align with current work | Review the current graph, editor, and check-only, explain, and fix flows. Agree file ownership while other work is active. | Identify reusable components, supported transitions, and tests before touching shared files. |
| 1. Editable graph | Extend the graph in Workflows. Add, select, and edit nodes, configure parallel groups and existing failure loops, and share state with Steps. | Open an existing starter, change it visually, save and reload, and confirm the resulting JSON and execution semantics round-trip. |
| 2. Preflight and run evidence | Show validation findings at the relevant node. Render waits, retry counts, and verification details from the same run state. | Two scripted server profiles overlap, the group joins before simulation, and Icarus exercises a SystemVerilog pass, a retry, and an exhausted loop. Check timeout, skipped nodes, missing commands, and same-server errors in the app. |
| 3. Artifact connections and goal loops | Add named file and report bindings, overlap checks, and bounded goals that support multiple checks. | Wrong type, missing output, concurrent write, and stale evidence are detected. A verified prior candidate remains identifiable after a later failed attempt. |
| 4. Optional retrieval | Wire an approved lookup or a local fixture through the node policy. | Verify Off, When needed, Always, no matching source, and unavailable connector. Show lookup reason and evidence. |
| 5. Explicit dependencies if needed | Support partial joins and conditional branches when a real project repeatedly requires them. Preserve existing workflows and saved run history. | Simulation can begin when RTL and testbench are ready while an unrelated lane runs. Test failure propagation, cancellation, retry invalidation, and reopening old runs. |

The first usable delivery is Phases 0 through 2. Complete it as an opt-in UI path, with existing starters and Steps remaining usable. Check the desktop-width layout and narrow editor layout. Use scripted servers to prove orchestration locally and use real tools to prove the FPGA checks. Benchmarking model quality is a separate acceptance exercise.

## Real project acceptance

- **Editor usefulness:** compare building and diagnosing the same workflow in Graph and Steps. Record setup time, mistakes caught before running, and whether the failed step and next action are clear.
- **First FPGA trial:** run the capture-only ADC-to-DDR workflow with Qwen when the server is available. Preserve existing timing-measurement behavior, pass the SystemVerilog capture and loopback regressions, validate the block design, and record verified DDR readback on hardware. Mark unavailable checks explicitly.
- **Daily usefulness:** track accepted patches, time to verified result, manual interventions, and any missed required check across several real tasks. Use the existing workflow as the comparison. Advance to a more flexible scheduler when the workflow itself repeatedly blocks useful work.

## Recorded decisions

- **User priorities:** editable, reusable workflows, graph and step editing, proper connections, agent and tool checks, human decisions, bounded loops toward a goal, and retrieval only when useful. Develop and verify locally while the large-model server is unavailable. Keep SystemVerilog first and the exact hardware identity private. Coordinate with work already in progress.
- **Proposed implementation choices:** extend the graph already in Workflows, keep one workflow definition, use deterministic tools as pass gates, and ship editing and preflight before introducing new scheduling semantics. Use scoped retrieval with an auditable decision. Commit completed slices with the decisions and validation evidence recorded.

## Repository entry points

- [Workflow types](../src/shared/api.ts) and [execution and validation](../src/workflow.ts)
- [Workflows screen](../web/src/workflows/WorkflowsScreen.tsx), [graph](../web/src/workflows/WorkflowGraph.tsx), and [AI drafting](../src/workflow-draft.ts)
- [FPGA roadmap](FPGA-ROADMAP.md) and [existing parallel execution tests](../test/workflow-parallel.test.ts)
