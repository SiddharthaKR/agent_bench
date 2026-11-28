# Phase 2f: Agent Bench as a desktop app (Electron)

You work alone; nobody can answer questions. Read `briefs/common.md` (follow its "Test first (TDD)" section), `docs/plan-big-models.md` (Form and Phase 2f) and `src/server/main.ts`. The app is the owner's priority. Smallest complete change: wrap the existing server and web build, and rewrite nothing. When a choice is not settled here, take the smaller option and list it under "Choices I made" in `docs/rounds/2026-11-28-desktop-2f.md` (write it as you go). Do not commit. Do not touch `config.local.json`.

Dependencies: add `electron` and `electron-builder` as devDependencies (pin exact versions that are at least a few weeks old). Nothing else.

## 1. Run the app from the repository

- `npm run desktop` builds the web app if `web/dist` is missing, then starts Electron.
- Electron's main process starts the same server in-process:
  - Move the server start in `src/server/main.ts` into an exported `startServer({ root, dataDir, port, host, folder })` that returns the URL and a `close()`. `npm run app` keeps working exactly as today (CLI flags unchanged).
  - In the app: host `127.0.0.1`, port 0 (a free port), so it never clashes with a running `npm run app`.
  - TypeScript loading: use the existing `tsx` (its register API) in the main process, or compile, whichever is smaller. Say which.
- One `BrowserWindow`:
  - loads the server URL
  - title "Agent Bench — <project folder name>"
  - remembers its size and position in the user data folder
  - `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`
  - links to other sites open in the system browser, never inside the app
- Closing the window stops the server and quits (on Windows and Linux).

## 2. Native features through a small preload bridge

- `preload` exposes `window.agentBench = { isApp: true, chooseFolder(): Promise<string | null> }`, nothing more.
- The web UI uses it when present:
  - The Folder box in the file tree gets a **Browse…** button that opens the system folder dialog. Typing a path still works.
  - Without `window.agentBench` (the browser version) the Browse button is hidden.
  - Put this in a tiny module with a test that the button shows only when the bridge exists.
- **Menu:**
  - File: Open Folder… (same dialog; the UI switches folder), Reload, Quit
  - View: Zoom in, Zoom out, Reset zoom, Toggle full screen, Developer tools
  - Help: About (version)
- The last project folder is remembered: the UI already keeps it in localStorage, which persists in Electron. Check that it does.

## 3. Where files live

- **Read-only, shipped with the app:** `agents/`, `workflows/`, `config.json`, `web/dist`.
  - Running from the repo: the repo itself.
  - Installed: the app's resources folder.
- **The user's data, writable:** `runs/` (sessions, traces, results) and `config.local.json`.
  - Running from the repo: the repo (today's behaviour).
  - Installed: the user data folder (`%APPDATA%/Agent Bench` on Windows, `~/.config/Agent Bench` on Linux). `loadConfig` reads `config.local.json` from there. If none exists, copy nothing and use `config.json` alone.
- Agents created or edited in the app go to the data folder when installed (resources are read-only). Agents in the data folder override shipped ones of the same name; list both.
- Tests first for the path choice: a pure function `appPaths({ packaged, resourcesDir, userDataDir, repoDir })` returning `{ root, dataDir, agentsDirs, runsDir, configLocal }`.

## 4. Installers

- `npm run desktop:dist` builds with electron-builder:
  - Windows: an NSIS installer with a Start menu shortcut
  - Linux: an AppImage (and a .deb if it needs no extra tools)
- Build the Windows installer on this PC and report its path and size. The Linux build may be configured only (it cannot be built here); say so.
- App name "Agent Bench"; app id `com.agentbench.app`. Icon: a simple placeholder SVG/PNG in `desktop/` that you draw (no third-party logo).

## Checks

`npx.cmd tsc --noEmit` (root and `web/`), `npx.cmd vitest run` with `C:/iverilog/bin` on PATH (2 quality tests fail on this PC from its local config before your change; say if anything else fails), `npm.cmd run web:build`, `npm.cmd run app -- --port 4600` still starts (then stop it), and `npm.cmd run desktop` opens a window that shows the editor (start it, check the server answers on its port, then close it; report what you saw). Report the counts and each new test, and that you saw it fail first.
