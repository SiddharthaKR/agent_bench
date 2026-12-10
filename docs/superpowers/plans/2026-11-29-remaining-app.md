# Remaining app work implementation plan

> **For agentic workers:** Use subagent-driven development task by task. The owner requested smaller agents, lighter reasoning, sequential delivery, and unattended execution.

**Goal:** Complete the everyday-use fixes, UI/tutorial requests, then roadmap items 7–13 in order.

**Architecture:** Extend the existing Electron/TypeScript app and its current tool, workflow, settings, and guide contracts. Keep each subsystem in focused files and integrate through existing entry points. Use fake models/providers for deterministic behavior checks and the local model for relevant app flows.

**Tech stack:** TypeScript ESM, React, Electron, Vitest; existing dependencies only.

**Spec:** `docs/plan-big-models.md` items 7–13; `briefs/common.md`; the owner's requests in this chat.

## Global constraints

- No new dependencies, git operations, pushes, or replacement of unrelated local work.
- Smaller coding subagents with low reasoning; Antigravity use for remaining source was declined by the owner.
- Add/change behavior with a meaningful failing test first; check layout in the app.
- Keep tutorials switchable off using both the global guides config and user guides setting.
- Use AntiSlopUI guidance for UI changes: clear hierarchy, SVG icons, visible focus, reduced motion, accessible contrast.
- External server/hardware/auth measurements cannot be represented as local verification.

## Review focus

- Unsaved or conflicted files survive asynchronous AI file creation.
- Disabled features perform no model probes or cloud requests.
- Drafts and tutorials do not overwrite existing project/workflow files.
- Tool outputs, CSV files, and imported settings are bounded and validated.
- Changes preserve Windows/Linux behavior and existing command/provider choices.

## Ordered tasks

- [x] Run new module, edit, documentation, and workflow tasks with the real local model; fix exposed file-list, active-tab, and Windows tool-discovery faults. Evidence: `docs/rounds/2026-11-29-everyday-app-session.md`.
- [x] Update icon and folder controls; build and inspect. Native folder bridge remains primary on desktop, path form available in browser.
- [x] Highlight exact workflow tutorial controls, scroll them into view, remove highlights on close, and add a distinct portable example. Files: `web/src/workflows/{TutorialTour.tsx,tutorial.ts,WorkflowsScreen.tsx,workflows.css}`, workflow tutorial tests, `examples/workflows/`. All targets and cleanup checked in the app; eight focused tests passed; independent review found no concrete issue.
- [x] Implement practical network/Wireshark tutorial with entry control, conditional highlights and missing-target instructions. App checks confirmed terminal/chat targets and guides-off cleanup; focused tests and web build passed.
- [x] Implement RTL waveform generation/viewing tutorial with a safe sample generator, portable simulation command, VCD opening, waveform controls and optional GTKWave. App QA: premature Open shows a retryable instruction; explicit simulation passes; VCD opens; signal selection, cursor, zoom and unsigned radix work; GTKWave target highlights; Done clears highlights. Sixteen focused tests and web build passed.
- [ ] Complete item 7 from `briefs/item7-workflow-drafts.md`: verify drafts/Stop/discard/new commands/live local model, fix review findings, then document evidence.
- [ ] Execute item 8 from `briefs/item8-speculative-decoding.md`: compatibility probe/cache, off by default, safe fallback, status/suggestion/speed display.
- [ ] Execute item 9 from `briefs/item9-csv-plots.md`: summaries, numeric comparisons, CSV Table/Plot, line/step/XY charts, locked Y/grid, light high-resolution project PNG exports including network and wave views.
- [ ] Execute item 10 from `briefs/item10-cloud-modes.md`: inspect existing helper implementation before integration; privacy policy/redaction/preview/log, Copilot/Gemini providers, local-builder MCP and cloud-main mode.
- [ ] Execute item 11 from `briefs/item11-terminal-chat.md`: shared persisted sessions, interactive commands and approval/diff handling, app-server and standalone modes.
- [ ] Decompose and implement item 12 against its approved roadmap acceptance criteria: opt-in debug starters, must-fail reproducer, driver tracing, board debug helpers.
- [ ] Decompose and implement item 13 against its approved roadmap acceptance criteria: sourced seed files, matcher, controlled candidate/confirmation lifecycle, hints/symptoms, debug-only advisor. Preserve deferred LoRA measurement requirement.

## Verification and completion

- [ ] For each task: targeted tests and type checks; app check where visible/model behavior matters; independent review of substantive logic.
- [ ] Run combined root/web checks and the full suite with `C:/Program Files/Git/bin` and `C:/iverilog/bin` on PATH. Windows' WSL Bash alias fails on this laptop; installed Git Bash passes the shell tests.
- [ ] Record completed behavior, actual checks, and external blockers. Leave the working app usable and do not claim unperformed server/provider/hardware measurements.
