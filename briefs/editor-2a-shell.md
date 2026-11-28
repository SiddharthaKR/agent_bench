# Phase 2a: editor shell and Work screen layout

You work alone; nobody can answer questions. Read `briefs/common.md`, `docs/plan-big-models.md` and the approved mock-up description below. Smallest complete change: restyle and re-arrange what exists; no new server features, no new dependencies, no rewrite. When a choice is not settled here, take the smaller option and list it under "Choices I made" in `docs/rounds/2026-11-28-editor-2a.md` (write that report). Do not commit. Do not touch `config.local.json`, `runs/`.

## Approved layout (dark by default; the light theme keeps working)

- **Top bar** (44 px): "Agent Bench" in Bricolage Grotesque 600; the project folder name; on the right the Agent or Workflow choice and the Model server select (show `id · model`), a connection dot with "Connected" or the error, the theme toggle, and "Lab tools". The view buttons move out of the top bar.
- **Activity bar** (48 px, left, icon buttons 44×44 with `aria-label` and a tooltip): Work, Workflows, Trace, Agents, and Results when Lab tools is on. Inline stroke SVG icons, no emoji, no icon library.
- **Work screen** as three columns: file tree (220 px, with the folder field kept at its top); editor (tabs for open files, if the current editor has only one file, keep one tab; pending agent changes shown with the existing proposal diff and Accept and Reject buttons in a bar above the code); **agent panel** on the right (380 px) holding the existing feed and message box.
- **Live figures** at the top of the agent panel, four cells:
  - Speed (tokens/s while streaming, from `stream` event text length / 4 over time, or `usage.outputTokens` deltas if present; label it "~tok/s")
  - First token (seconds from status `working` to the first `stream` event)
  - Context (`usage.contextTokens` of the server's `contextTokens` when known)
  - Step and time (number of `step` events and seconds since `working`)

  Show "—" when there is no value. Put this logic in a small pure function in `web/src/work/` with unit tests.
- **Steps in the feed** as compact rows: a status mark, the tool name in mono, the target; the existing detail opens on click.
- **Status bar** (24 px, bottom): the server id and model, and the trace folder of the session when known.

## Style (AntiSlopUI rules)

In `web/src/theme.css` tokens: dark ground `#0F1115`, panels `#13161B`, borders `#23272F`, text `#D6DAE1`, muted `#8C93A1` (check 4.5:1 on the panels), accent olive: buttons `#4D7C0F` with white text, accent text and focus ring `#9BC45A`. Fonts: Bricolage Grotesque for display, Inter 400/500 for body, JetBrains Mono for code, from Google Fonts in `web/index.html`. Radius: inputs and buttons 6 px, cards 8 px. Hover by colour only, 100–150 ms; a visible `:focus-visible` ring; no animation under `prefers-reduced-motion`. No gradients, no glass, no pill buttons (a status badge may be round).

Other screens (Workflows, Trace, Agents, Results) only pick up the new tokens and shell; do not re-lay them out.

## Checks

`npx.cmd tsc --noEmit` (root and `web/`), `npx.cmd vitest run` (two quality tests fail on this PC from its local config before your change; say if anything else fails), `npm.cmd run web:build`. Report the counts.
