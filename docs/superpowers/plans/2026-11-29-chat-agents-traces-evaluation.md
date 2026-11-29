# Chat, agents, traces and evaluation implementation plan

**Goal:** Make everyday agent use clear, provide explicit automatic approval, expose current-chat traces, and evaluate models and hardware with useful defaults.

**Architecture:** Extend the existing TypeScript/React app and optional evaluation plugin. Reuse session approval, trace, skill and benchmark infrastructure. Keep changes scoped across light subagents; the coordinator integrates contracts and evaluation changes. No new dependencies. The owner requested unattended development and a plan commit; this supersedes the earlier no-git instruction for this work.

**Design decisions:** YOLO is an explicit per-session opt-in, off by default, and approves app permission requests for edits, commands and tool permissions, including cloud previews. It does not answer substantive model questions or disable tool validation. Skills can be selected from an existing global library and enabled per agent. Tools/skills use contained, searchable lists rather than growing the page. Traces expose current chat and filters. Evals defaults to a model/hardware comparison workflow and plain task selection; remove dev/held-out controls from the main evaluation experience while retaining CLI compatibility and independent scoring.

**Update:** The owner removed the Superpowers plugin during implementation. Continue under repository rules without its approval gates. Initial work and this plan were pushed to master at `30773f0` before development resumed on `codex/chat-agents-traces-evals`.

## Tasks

- [x] Investigate Problems and Output data sources; explain their purpose and fix missing command output if reproducible.
- [x] Add YOLO session approval mode, including pending and subsequent edit/command requests, with visible state and regression tests.
- [x] Improve chat action layout, assumptions/approval cards, wrapping and scrolling at narrow widths.
- [x] Contain agent settings tools/skills, expose available items through clear selection, and allow adding global skills without duplicating or overwriting files.
- [x] Diagnose current-chat trace discovery/selection; fix the cause and add model, agent, status and text/session filters with tests.
- [x] Replace main Evals split controls with model/hardware goals and ordinary task selection. Add a default runnable workflow for model quality and hardware performance, preserving suite-specific prerequisites and honest result metrics.
- [x] Integrate scoped changes, run regression tests and root/web typechecks/build, review changes and exercise the UI in the desktop-backed app.
- [x] Record evidence and remaining external prerequisites. Commit only intended changes, preserving unrelated workspace edits; no push unless requested.

## Ownership and verification

Chat/approval agent: session approval behavior and Work UI. Agent settings agent: agent editor/global skill integration. Trace agent: trace API/discovery and Trace UI. Coordinator: shared contract integration as needed, Evals workflow/UI, plan, review and end-to-end checks. Agents must announce exact shared-file needs before editing them and must not commit. Meaningful behavior tests should fail before fixes; layout checks use the actual app. Exclude `.claude/**` test copies, use Git Bash and Icarus on PATH, and run broad tests serially.

## Review focus

Automatic approval must apply to command proposals as well as edits and survive session switching correctly. Failed tools remain failures. Global skill paths must be validated and inactive skills must not enter model prompts. Trace filters must not hide a current session without explanation. Evaluation runs must use the selected model configuration, bounded defaults and independent scoring; hardware performance must describe measurements actually available rather than invented scores.
