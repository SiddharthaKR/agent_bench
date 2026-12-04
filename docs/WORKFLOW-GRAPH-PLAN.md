# Editable workflow graphs for Agent Bench

## Goal

Let an FPGA developer assemble a workflow on an interactive canvas by connecting agents, tools, scripts, and human checks. Graph and Steps are two views of the same saved workflow. Text drafting is an optional shortcut. The graph should show what each connection carries, what is running, what is waiting, and what evidence is required to finish.

The product must support bringing your own project, workflow, tools, and agents. Each piece is configured independently and bound into the workflow where it is needed.

| Bring your own | How it plugs in |
|---|---|
| Project | Open an existing project folder. Bind project files and commands to the workflow's named inputs. Build outputs and logs are written to the configured project or run locations. |
| Workflow | Create one on the canvas, duplicate a starter, or load a saved workflow definition. Rebind project resources when moving it to a new folder. |
| Tools | Use built-in tools, existing project scripts and commands, or configured MCP tools. Give custom tools explicit inputs, outputs, arguments, and time limits where the tool cannot declare them. |
| Agents | Choose a built-in or custom agent definition. Give it role instructions, an allowed tool set, a model server, and node limits. Let the same workflow use a different agent or model without rewiring its file contracts. |

Check workflow should identify missing project paths, tool registrations, agent definitions, and model settings and offer a way to bind each one. When opening a workflow from another project, inspect its commands and requested capabilities before running it.

SystemVerilog is the first implementation and verification target. The first real project trial is capture-only ADC to DDR on the private RFSoC flow. PyRPL-style mixed Python and RTL is the next project class. Use this PC for development and mechanical verification. Use the intended Qwen 3.7-class open models when server access returns to measure daily usefulness. Gemma can supply local smoke tests.

## Starting point

Agent Bench already has saved workflow JSON, starter templates, a Steps editor, Draft with AI, and a graph strip with retry arcs and step status. The engine supports agents, commands, pauses, bounded retries, and parallel groups. A parallel group runs consecutive steps together and joins before the next step. Agents in one group require different configured servers. The Office Knowledge agent provides a retrieval entry point where a connector is configured. Existing check-only, explain, and fix work is a candidate for reuse once it lands and is verified.

The first design decision is to extend the existing graph and editor. Keep their execution semantics and saved workflows compatible. Add richer dependencies when a recurring workflow needs execution beyond the current grouping model.

## What the developer sees

1. Open the canvas from **New workflow** or a starter. Add a node from the palette, then drag from an output port to an input port. Clicking a port and choosing a destination offers the same operation by keyboard. **Draft with AI** optionally puts a proposed workflow on that canvas for review. Show any newly proposed commands or capabilities before saving or running.
2. Switch between **Graph** and **Steps** without losing the draft. Select a node to edit its task, agent, permissions, budget, or command. Use visible connectors for execution order and artifact inputs. Group parallel steps and draw a bounded failure return. The editor reports which execution graphs fit the current engine's ordering and group-join rules.
3. Run **Check workflow** and fix any problems at the affected node or connection. Show errors that block a run and warnings that need review. Offer a clear reason when a connection is unavailable.
4. Run the workflow. Each node shows its status, time, and the reason it is waiting. Click a node to see its files, actual commands, and first actionable diagnostic. Open the trace or log for that exact attempt to see what happened in detail. On a retry, show which attempt ran and which later checks must run again.
5. Save the workflow as a reusable template with named project inputs. Bind those inputs when using it in a new project. Prompt changes update a reviewable draft. They are applied only when the user accepts them.

## Nodes, inputs, and authority

| Node | Settings and evidence |
|---|---|
| Agent | Task, agent and model server, read and write scope, tools, time or turn limit, retry budget, and files changed. |
| Tool or command | Project command or tool, input paths, command arguments, timeout, expected outcome, output paths, and log. |
| Human review | The diff or evidence to inspect and where the workflow resumes. Initially use the existing post-step pause. It allows review before downstream checks resume. Chat's ask-before-edit setting does not apply to workflow agent steps. |
| Research agent | A focused question, approved web, document, or read-only MCP search tools, timeout, and an evidence result with excerpts, references, and unresolved questions. |

## Connectors and interface contracts

Give each artifact port a name, type, and cardinality. File ports can also declare an exact path, a permitted pattern, or a configurable filename. For a registered tool, derive the ports from its declared inputs and outputs. For a custom script, let the user declare the files and reports it consumes and produces. The launcher binds those inputs to script arguments or to an explicitly configured staging path.

When the user starts a connection, highlight compatible inputs. A compatible type with a different filename opens a mapping choice. The user can pass the real path as an argument, stage an explicit copy under the required name in the consumer's run folder, or insert a conversion step. An incompatible type stays disconnected and shows what the receiving port needs. An adapter is a visible node with its own inputs, outputs, and result.

### AI connection helper

Offer **Help connect** on a port, a rejected connection, or a preflight finding. Give the helper the two port declarations, relevant project files, and the tool or script's actual arguments or documented interface. It can suggest the missing filename or argument binding, a supported converter, or a small wrapper with a proposed check. Start with a direct mapping when the evidence supports one. For missing or ambiguous details, show the assumption and ask for the specific input. If the node permits on-demand research, the helper can request a targeted lookup for the missing interface fact.

Show the exact connection or proposed file diff before applying it. Generated code follows the existing edit review and project write scope. Run deterministic validation on the proposed connection. After approval, use the relevant parser, compiler, or simulator to check the adapter before a downstream node consumes it. A failed or unverified adapter has its own status in the graph. The helper cannot grant itself permissions, override an interface check, or mark an adapter verified.

For example, an RTL agent produces `rtl/capture.sv`. If a simulation script accepts a path argument, bind that file directly. If the script requires `rtl/top.sv` and a module named `top`, changing the staged filename alone does not satisfy the module requirement. The editor can show that requirement and offer a wrapper or a script setting. Before the script starts, the runner checks that the declared artifact was produced by the current attempt and that any configured interface check passes.

Keep execution order, artifact bindings, and permissions distinct. An execution connection says when a node can start. An artifact binding says which exact result it uses. A read or write permission applies through the execution tools regardless of how the node was reached. A simulator may consume a design and a testbench without allowing either agent to change the other's files.

Start artifact bindings with a few named types covering HDL sources, HDL testbenches, simulation logs, and verification reports. Resolve project-relative paths and check required inputs, types, and declared write collisions before execution. For a file produced during the run, validate its declaration up front and check its presence and type before the consumer starts. Record which attempt produced it. Commands must use the same workspace boundaries as their node, or require the existing explicit command approval. A path or file type check establishes a usable connection. Simulation, synthesis, timing tools, and hardware checks supply engineering evidence.

### Item 4 proposal — Make graph connections explain themselves

**Current behavior.** The canvas uses generic In/Out handles for Run after and Run together. It shows a message after a drop and lists **Check workflow** findings above the canvas. Explicit dependencies and retry routes appear as node annotations. Preflight can compare declared artifact types and optional HDL facts. The current screen supplies the declarations. Command input staging requires an explicit source path and destination. Treat same-name port matches as preflight suggestions until the workflow has a runtime binding.

**Interaction.** Keep the canvas labels short. A pointer or keyboard selection opens one compact connection inspector in the space already used for the node inspector. During a drag or keyboard connection, highlight valid targets and show a concise reason when the user focuses, hovers over, or drops on an invalid target. Show which steps would move when connecting stages and which steps would start together when creating a parallel group. Allow cancellation before applying a stage move or merge. An existing link can be inspected in read-only run history.

| What the user selects | What Bench explains |
|---|---|
| Run after | Which stage follows which and whether the drop would move an entire stage. |
| Run together | Which steps share the group, where the group joins, and any conflicting server assignment, output path, or retry route. |
| Dependency | Which named prerequisite must finish and whether the dependent step waits for pass, failure, or either outcome. |
| On failure | The destination, the configured round limit, and any setup issue with the route. |
| Declared file handoff | What the producer declares, what the receiver expects, the resolved paths and optional staging destination, and the evidence available for the match. Label inferred candidates and unresolved paths explicitly. |

**Delivery order.**

1. Add connection-specific results to the existing connection rules and give relevant preflight findings stable references to both endpoints and the affected port, if any. Use the same rules for preview, drop, and **Check workflow**. Keep legacy stage order and explicit dependency scheduling behavior. Show dependency links from actual `dependsOn` values and keep visual adjacency from implying a dependency in that mode.
2. Wire the inspector to the existing canvas and **Check workflow** findings. Use labels such as **Ready**, **Blocked**, and **Needs verification** with a reason and one relevant action. Show control flow first. Expand file and interface details only when requested. On a rejected drop, keep the endpoints available for inspection so the reason survives after releasing the pointer.
3. Show verified workspace facts only when a local check supplies them. Compare declared type and resolved path first, then show HDL module and port checks when supported. For a future output, show that the declaration can be checked now and the actual file will be checked by the configured tool when it runs. A possible pairing is a suggestion until the workflow has a real binding. If the current input binding can represent the fix, offer to edit that field. Put new artifact transport or scheduler behavior in a separate change.
4. Route **Plan interface fix** through the existing AI planning flow with just the selected endpoints, observed issue, and relevant fields. Prefer direct path or argument changes, then explicit staging where applicable. Surface a wrapper as a proposal only when configuration alone cannot satisfy the contract. Show the exact proposed changes for review and rerun deterministic checks after the user applies them.

**Local acceptance.** Build a SystemVerilog example with **Write RTL**, **Write testbench**, and **Simulate**. Verify that the inspector explains why simulation waits for both prerequisites in a workflow with explicit dependencies, and reflects the existing join behavior in a parallel group. Exercise drag and keyboard, a same-server conflict, two writers targeting one path, an invalid dependency cycle, and a valid bounded retry. Exercise a missing file, an artifact type mismatch, and a filename match with the wrong HDL module. Verify that a suggested binding remains a suggestion after save and reload, and that an applied, supported binding can run a real Icarus simulation. Use a scripted model for the AI proposal test and validate the compact inspector at laptop width.

## Goal loops and branches

Every runnable agent, tool, and research node has an execution budget in its inspector. Start with a per-attempt timeout, a maximum number of attempts, and a total node time budget. Agent nodes can also cap model turns. Show the inherited defaults and the effective values. Label attempts explicitly so a setting such as “2 attempts” means one initial run and one retry. A workflow deadline caps all work across nodes and loops. Human review shows a paused state and can have a separate response deadline.

Distinguish rerunning one node after a transient failure from returning to an earlier node to repair a candidate after a failed engineering check. Both consume the applicable budget. Show how much time and how many attempts remain. An expired budget stops further retries and retains the latest diff and evidence with an explicit timeout or exhausted status. Later checks that did not execute remain visible as **Not run**.

Use an observed result as the goal. For a repair loop, an example is that the ADC capture test and the original loopback regression both pass on the same candidate.

1. Build or edit the candidate and run the configured check.
2. On a passing result, continue after the loop. On an eligible functional failure, send the diagnostic to the repair step and rerun the affected checks.
3. Apply a maximum number of attempts and a total time budget. Cancel or stop on an unavailable tool, an invalid configuration, or no progress under the configured rule. Retain the latest diff and logs when the loop stops.
4. When the goal needs board evidence, show **Needs human verification** until the test result is recorded. Preserve separate statuses for a successful edit, a verified result, and a check that did not run.

The existing failure retry is the first graph loop. A later goal node can support pass, retry, or pause decisions based on multiple checks. Optimization loops can additionally retain the best passing candidate under an explicit timing or resource target and a functional regression gate. Keep ordinary dependency connections acyclic. Represent retries as an explicit bounded operation with its own attempt history.

## Trace and log drill-down

Keep the graph readable with a status and short reason. The node inspector shows the selected attempt, command or tool name, duration, first diagnostic, and available artifacts. Use **Open Trace** for an agent trace and **Open Log** or **Open Report** for a command or tool result. A tool event within an agent trace can link to the relevant event or output when available.

Persist a reference per workflow run, node, and attempt. Link to the exact trace or artifact for that attempt and retain earlier attempts after a retry. A node that did not run has a reason and no execution link. If an old run lacks a link or an artifact is unavailable, keep the saved summary and show that limitation.

For synthesis or simulation, show the evidence that determined the verdict. Distinguish a tool launch failure, compile failure, simulation mismatch, and a completed run that missed its timing goal. A passing command can still have warnings and reports worth opening. Check that navigation opens the correct attempt after a retry and after reopening a saved run.

## Knowledge lookup policy

Offer a read-only research agent as an optional capability on eligible nodes. **Off** is the default. With **When needed** enabled, the calling node sends a focused question only when project evidence is insufficient. The user selects which search tools the researcher can use, such as web search, project or indexed document search, or a read-only MCP search connector. An explicit research node remains available for workflows that require the same lookup every run.

The researcher returns a concise evidence packet with findings, references, and unresolved questions. Its role is to supply information. The calling node retains responsibility for implementation, and the workflow retains responsibility for verification. Research has no project-write tools or MCP actions that mutate external state. Show why the lookup happened, which sources were searched, and whether it was found, empty, unavailable, or skipped.

Configure the policy visually on the affected node. For an IP parameter, a workflow could read project files first, then ask the researcher to check approved documentation if the value remains unknown. Scope external requests to an approved source and avoid sending private project details in searches. Reuse the existing research agents and connector approvals where configured. Retrieved content remains evidence and cannot change the workflow's instructions or permissions.

## Delivery sequence and acceptance

| Phase | Deliverable | Acceptance on this PC |
|---|---|---|
| 0. Align with current work | Review the current graph, editor, and check-only, explain, and fix flows. Agree file ownership while other work is active. | Identify reusable components, supported transitions, and tests before touching shared files. |
| 1. Editable graph | Extend the graph in Workflows. Add nodes from a palette, connect visible ports, configure parallel groups and existing failure loops, and share state with Steps. Support a first file binding where it can be represented with existing project variables and execution order. | From a blank canvas, connect an RTL output and a testbench to a simulator, then save and reload. Reject an incompatible connection, explain why, and confirm existing workflows retain their execution semantics. |
| 2. Preflight and run evidence | Show validation findings at the relevant node. Render waits, retry counts, and verification details from the same run state. Add trace and artifact drill-down for each attempt. | Two scripted server profiles overlap, the group joins before simulation, and Icarus exercises a SystemVerilog pass, a retry, and an exhausted loop. Check timeout, skipped nodes, missing commands, and same-server errors in the app. Open the failed and passing attempts after reopening a saved run. |
| 3. Artifact contracts, connection help, and goal loops | Expand named file and report bindings to exact filename and argument mappings, explicit adapters, overlap checks, and bounded goals that support multiple checks. Add AI assistance at the connection or validation finding. | Wrong type, missing output, concurrent write, and stale evidence are detected. With a scripted model, verify a suggested direct binding, a proposed adapter that needs review and a passing check, and a missing fact that stays unresolved. Test explicit staging and a filename match with a wrong module interface. A verified prior candidate remains identifiable after a later failed attempt. |
| 4. Optional research | Wire a read-only research agent through the node policy and expose an explicit research node. Test locally with fixture search results. | Verify Off, When needed, explicit research, no matching source, and unavailable connector. Confirm that known facts trigger no lookup and that a successful lookup returns sources without modifying project files. |
| 5. Explicit dependencies if needed | Support partial joins and conditional branches when a real project repeatedly requires them. Preserve existing workflows and saved run history. | Simulation can begin when RTL and testbench are ready while an unrelated lane runs. Test failure propagation, cancellation, retry invalidation, and reopening old runs. |

The first usable delivery is Phases 0 through 2. Complete it as an opt-in UI path, with existing starters and Steps remaining usable. Check the desktop-width layout and narrow editor layout. Use scripted servers to prove orchestration locally and use real tools to prove the FPGA checks. Benchmarking model quality is a separate acceptance exercise.

## Real project acceptance

- **Bring-your-own setup:** open an existing project with a user-defined workflow, bind a project-specific script and a custom agent, and complete a verified run. Reopen the workflow in another folder and confirm that the editor identifies which resources need to be rebound.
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
