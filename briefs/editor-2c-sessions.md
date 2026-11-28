# Phase 2c: saved sessions and resizable panels

You work alone; nobody can answer questions. Read `briefs/common.md` and `docs/plan-big-models.md` (Phase 2c). Smallest complete change: reuse what exists (`src/session.ts`, `src/server/http.ts` session routes, traces, `web/src/work/`); no new dependencies. When a choice is not settled here, take the smaller option and list it under "Choices I made" in `docs/rounds/2026-11-28-editor-2c.md` (write that report). Do not commit. Do not touch `config.local.json`.

## 1. Sessions that are saved and can be resumed

Today the server keeps sessions in a `Map` in memory, and the UI shows one session at a time.

- **Save:** each session writes what it needs to resume under `runs/sessions/<id>/`:
  - `session.json`: id, title, agent, server, folder, created and updated times
  - its event list, as the UI receives it
  - the agent's message history (what the model sees next turn)

  Write as it goes, so a crash loses at most the reply in progress. Reuse the trace folder if it already holds this; say what you chose.
- **Title:** the first 60 characters of the first user message; can be renamed.
- **Server routes:**
  - list sessions for a folder (newest first)
  - open a saved session: rebuild it from disk so new messages continue with the same history; a session open in memory is reused
  - rename
  - delete (removes its folder under `runs/sessions/`; never touches the project files)
- **UI, agent panel:**
  - a session picker at the top: current title, then a list with New, switch, rename and delete
  - delete asks to confirm
  - switching while a session is working is allowed; the working one keeps running
  - the last open session per folder is remembered and reopened on load
- **Tests:**
  - save then reopen gives the same events and history
  - list order
  - rename
  - delete removes only its own folder
  - an unknown id gives a clear error

## 2. Resizable panels

- Drag handles:
  - between the file tree and the editor
  - between the editor and the agent panel (chat)
  - for the bottom panel, if one exists
- Use plain pointer events and CSS widths; no library.
- Limits: file tree 160–480 px; agent panel 300–720 px.
- Each handle is a real focusable element: `role="separator"`, `aria-orientation`, `aria-valuenow`, `aria-valuemin`, `aria-valuemax`. Left and right arrow keys move it 16 px.
- Sizes are saved in localStorage (in try/catch, like `stored()` in `App.tsx`).
- Double-click resets to the default.
- Put the clamping and saving logic in a small pure function with tests.

## Checks

`npx.cmd tsc --noEmit` (root and `web/`), `npx.cmd vitest run` with `C:/iverilog/bin` on PATH (2 quality tests fail on this PC from its local config before your change; say if anything else fails), `npm.cmd run web:build`. Report the counts.
