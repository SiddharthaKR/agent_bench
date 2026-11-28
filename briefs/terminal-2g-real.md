# Phase 2g: a real terminal (xterm.js + node-pty), tabs and splits

You work alone; nobody can answer questions. Read `briefs/common.md` (follow its "Test first (TDD)" section), `src/server/http.ts` (the `/api/terminal` routes and `checkSafety`), `src/server/sse.ts`, `src/tools/exec.ts`, `web/src/work/terminal.ts`, `web/src/work/BottomPanel.tsx`, `web/src/work/WorkScreen.tsx`, `desktop/main.mjs` and the electron-builder settings in `package.json`. When a choice is not settled here, take the smaller option and list it under "Choices I made" in `docs/rounds/2026-11-28-terminal.md` (write it as you go). Do not commit. Do not touch `config.local.json` or `workflows/workflow-1.json`.

**The owner approved exactly two new packages:**
- `@xterm/xterm`, plus `@xterm/addon-fit` from the same project, in `web/`
- `node-pty` in the root

Add nothing else. In particular, no WebSocket library.

## 1. Server: real shells

- New module `src/pty.ts`:
  - `createPtyManager()` spawns a login shell in the project folder with node-pty: `$SHELL` or `bash` on Linux and macOS, `powershell.exe` on Windows.
  - It is sized by cols and rows, with `TERM=xterm-256color`.
  - Each shell has an id. It keeps the last 256 KB of output, so a reconnecting or reopened tab redraws what was on screen.
- **Routes** (all behind the existing `checkSafety`):
  - `POST /api/pty`: `{folder, cols, rows}` returns `{id}`.
  - `GET /api/pty/:id/stream`: SSE. It first sends the kept output, then live output, then an `exit` event with the code.
  - `POST /api/pty/:id/input`: `{data}`, keystrokes, at most 64 KB per call.
  - `POST /api/pty/:id/resize`: `{cols, rows}`, clamped to 2–500.
  - `POST /api/pty/:id/kill`
  - `GET /api/pty`: lists the live shells (id, folder, title, alive).
- **Lifetimes and limits:**
  - At most 12 shells at once; the 13th gives a clear 429.
  - Shells live until killed, or until the app or server stops. On shutdown every shell's process tree is killed (reuse `killTree`).
  - A shell whose stream has been closed for 30 minutes is not killed; tmux-style, it keeps running.
- **Old route:** the existing one-shot `/api/terminal` route stays as it is, because project command buttons (Phase 4) use it.
- **Fallback:** if node-pty cannot load (a missing native build), `POST /api/pty` returns 501 with "Real terminal unavailable: <reason>". The UI then falls back to the old one-shot terminal. Nothing else breaks.
- Tests first:
  - a fake pty factory is injected, so tests need no real shell: create, stream with replay, input, resize clamp, kill, the 12-shell cap, the 64 KB input cap, unknown ids give 404, and the 501 fallback when the factory throws
  - one real node-pty smoke test (run `echo hi`, see `hi`), skipped with a clear message if node-pty fails to load

## 2. UI: xterm, tabs and splits

- The Terminal tab in the bottom panel becomes real xterm.js terminals.
  - Theme colours come from the app's CSS variables (dark and light).
  - The font is JetBrains Mono, falling back to monospace.
  - The fit addon resizes the terminal to the panel and sends resize.
- **Tabs:** `+` opens a new shell in the project folder. Each tab shows a title (the shell name, numbered) and an ✕ that kills the shell, after asking only if it is still running. Tabs survive switching panels and sessions; they reconnect by id and redraw from the kept output.
- **Splits, tmux-like:**
  - split right and split down, with the existing `Separator` for drag-resize
  - at most 4 panes per tab
  - keyboard: `Ctrl+Shift+5` split right, `Ctrl+Shift+"` split down, `Ctrl+Shift+Arrow` move focus, `Ctrl+Shift+W` close pane
  - The layout (which shells in which panes, and the sizes) is saved per project in local storage. Shells that are gone are dropped from it.
- **Copy and paste:** select to copy with Ctrl+Shift+C; paste with Ctrl+Shift+V or a right click. Plain Ctrl+C goes to the shell (SIGINT).
- **Agent reading:** "Send to agent" on a pane puts its last 60 visible lines into the chat box as a quoted block. The user still presses Send. The agent never types into a terminal.
- **Fallback:** if `/api/pty` returns 501, show the old one-shot terminal with one line saying why.
- Tests first, pure functions:
  - the split-layout reducer: split, close, the 4-pane cap, focus moves, and dropping dead shells from a saved layout
  - the keyboard-shortcut mapping
  - the "last 60 lines" extraction from a buffer snapshot

## 3. Desktop build

- node-pty must work in the Electron app.
  - Make sure electron-builder rebuilds it for Electron (`npmRebuild`) and that its native files are unpacked from the asar (`asarUnpack` for `node_modules/node-pty/**`).
  - The bundled server must load node-pty from `node_modules`, not inline it; mark it external in the server bundle step.
- `docs/usage.md`, Desktop section: add that the Linux build needs `python3`, `make` and `g++` for node-pty's native build if no prebuilt binary matches.
- Check that `npm run desktop` starts and a real shell opens in the window, if it can be done on this PC. Say what you could and could not check.

## Checks

- `npx.cmd tsc --noEmit` (root and `web/`).
- `npx.cmd vitest run` with `C:/iverilog/bin` on PATH. 2 quality tests already fail on this PC because of its local config, and the process-tree kill test can flake under load; say if anything else fails.
- `npm.cmd run web:build`.
- Report the counts, each new test, and that you saw it fail first.
- Confirm the existing terminal, Phase 4 project-command, session and workflow tests pass unchanged.
