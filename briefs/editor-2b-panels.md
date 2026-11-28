# Phase 2b: bottom panel (terminal and problems), editor tabs, find in files

You work alone; nobody can answer questions. Read `briefs/common.md` (follow its "Test first (TDD)" section) and `docs/plan-big-models.md` (Phase 2). Smallest complete change: extend what exists (`src/server/http.ts`, `src/server/files.ts`, `src/tools/exec.ts`, `web/src/work/`); no new dependencies, no terminal emulator library. When a choice is not settled here, take the smaller option and list it under "Choices I made" in `docs/rounds/2026-11-28-editor-2b.md` (write that report as you go). Do not commit. Do not touch `config.local.json`.

## 1. Bottom panel under the editor, resizable

Tabs: **Terminal**, **Problems**, **Output**.

- Height is resizable with the existing `Separator.tsx` and `panels.ts`: add a `bottom` panel, 120–600 px, default 200, saved like the others.
- The panel can be collapsed and opened by clicking its active tab.

### Terminal (a command runner, not a full emulator)

- One input line; Enter runs the command in the project folder.
- Output streams into the panel (stdout and stderr; stderr in the "bad" colour), with the exit code at the end.
- A Stop button kills the running command. Up and Down arrows go through this panel's history.
- Server:
  - a route that starts a command in a given folder and streams its output as events, like the session events (SSE)
  - a route to stop it
  - reuse `src/tools/exec.ts` or the same spawn code
  - the folder must be an existing directory
  - only local hosts may call it (the existing host check)
  - output is capped (keep the last 2000 lines)
- Shell: `cmd.exe /d /s /c` on Windows, `/bin/sh -c` elsewhere.

### Problems

- A pure parser, `web/src/work/problems.ts`, turns tool output into `{ file, line, column?, severity: "error"|"warning", message, source }` rows. Write its tests first, from real output lines:
  - Icarus: `rtl/a.sv:12: syntax error`
  - Verilator: `%Warning-UNUSED: rtl/a.sv:44:7: Signal is not used: 'x'` and `%Error: rtl/a.sv:3:1: ...`
  - Yosys: `ERROR: ...` with a file and line when given
  - Vivado: `ERROR: [Synth 8-439] module 'x' not found [C:/p/a.v:10]` and `CRITICAL WARNING: ...`
  - GCC/nvcc: `a.cu(12): error: ...` and `a.c:12:5: error: ...`
- Sources:
  - the results of `compile`, `lint` and `run_sim` steps in the session
  - the terminal's output
- Click a row: open the file in the editor at that line.
- The Problems tab shows the count of errors and warnings.

### Output

The live text the agent is writing (the current `stream` text), so the agent panel stays short.

## 2. Editor tabs

- Opening a file adds a tab; the active tab is highlighted; a close button per tab (`aria-label` "Close <name>"); a dot when unsaved.
- Closing an unsaved tab asks to save or discard.
- Up to 12 tabs; opening a 13th closes the oldest saved one.
- Tab list logic (open, close, activate, limit) in a pure function with tests first.
- A pending agent change to a file shows on its tab ("AI diff" badge).

## 3. Find in files

- A search box in the file-tree column (Ctrl+Shift+F focuses it).
- Server route: search a folder for a plain string or a regex.
  - It skips `node_modules`, `.git`, `runs`, `dist` and binary files.
  - Results: up to 500 matches, with file, line, and the line text trimmed to 200 characters.
  - Paths must stay inside the folder, the same rule as `src/server/files.ts`.
  - Tests first: matches, the skips, the 500 cap, a regex, paths outside the folder refused.
- Results grouped by file; click opens the file at the line.

## 4. Narrow windows

Below 1100 px window width, the agent panel must not slide off the right edge.
- The editor column shrinks first (`min-width: 0`).
- Below 800 px the file tree hides behind its icon-bar button.

## Checks

`npx.cmd tsc --noEmit` (root and `web/`), `npx.cmd vitest run` with `C:/iverilog/bin` on PATH (2 quality tests fail on this PC from its local config before your change; say if anything else fails), `npm.cmd run web:build`. Report the counts and list each new test and that you saw it fail first.
