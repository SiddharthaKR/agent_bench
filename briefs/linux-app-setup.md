# Brief: prepare the Linux app setup

Goal: the owner can install and run Agent Bench on his Linux machines (office servers .126 and .187, possibly a Linux desktop) with one script and clear docs, both as the desktop app (AppImage or .deb) and as the browser version. This PC is Windows: the AppImage cannot be built or run here, so everything must be checkable on Windows (tests, dry runs) and the final build is the owner's step on Linux.

Read first: `package.json` (`build.linux` already targets AppImage + deb, `asarUnpack` node-pty), `desktop/*.mjs` (launch, main, startup, build-server, icarus-path, preferences), `docs/HOWTO.md` section "Build the desktop app (Linux AppImage on the server)", `docs/server.md`.

## Build

1. **`scripts/linux/setup.sh`** (bash, idempotent, `--check` mode that only reports): checks and reports, with the exact install command for Ubuntu/Debian and RHEL/Rocky when something is missing:
   - Node ≥ the version in `package.json` engines (or 22), npm; `python3`, `make`, `g++` (node-pty build);
   - for the AppImage: `libfuse2` (or explains `--appimage-extract-and-run`); Electron runtime libs (`libnss3`, `libatk-bridge2.0-0`, `libgtk-3-0`, `libgbm1`, `libasound2`);
   - a display: `$DISPLAY` / `$WAYLAND_DISPLAY`; if none (headless server), says so and recommends the browser version over an ssh tunnel (`ssh -L 4600:127.0.0.1:4600`) or `ssh -X`;
   - tools used by Agent Bench, each optional with what it enables: `iverilog`/`vvp`, `verilator`, `yosys`, Vivado (`vivado` on PATH or a `settings64.sh` found under `/tools/Xilinx/*/Vivado/` or `/opt/Xilinx/...` — print the `source` line), `gtkwave`, `wireshark`/`tshark`, `tcpdump`, `iperf3`, `sockperf`, `tmux`/`screen`, `ssh`, the Copilot CLI (`copilot`), `ollama` or an LM Studio URL;
   - then (not in `--check`): `npm ci`, `npm run web:build`, and prints the next commands.
2. **`scripts/linux/build-desktop.sh`**: runs the checks, `npm run desktop:dist -- --linux AppImage deb`, then prints the produced files, `chmod +x` for the AppImage, and the `.deb` install command.
3. **`scripts/linux/install-desktop-entry.sh`**: for the AppImage, writes `~/.local/share/applications/agent-bench.desktop` and copies the icon to `~/.local/share/icons/` so it appears in the app menu; `--remove` undoes it.
4. **Linux runtime fixes** found while reading the code (fix them, with tests where there is logic): Icarus/Vivado PATH discovery is Windows-only in `desktop/icarus-path.mjs` — on Linux, add common install dirs and Vivado's `settings64.sh` environment when Vivado is configured; the terminal panel's default shell on Linux (`$SHELL`, else bash); the AppImage `--no-sandbox` / chrome-sandbox SUID issue (handle as electron-builder recommends, document it); user data in `~/.config/Agent Bench`; any hard-coded Windows paths or `.cmd`/`.exe` names in `src/` or `desktop/` that would break on Linux (grep and list them).
5. **Docs:** rewrite the Linux part of `docs/HOWTO.md` as a short step list using the scripts (desktop with a screen; headless server → browser version over an ssh tunnel); add the Linux row to `docs/GUIDE.md`/`web/src/guide/steps.ts` only if the guide mentions installing. Keep the Windows instructions unchanged.

## Rules

TDD for logic changes (test first, see it fail). No new packages. Never `git commit -a` / `git add -A`: stage named files only. Do not touch `workflows/*.json` you did not create, `config.local.json`, `autoresearch/`, `workflow-tutorial/`, `../Harness-esc`, `../Harness-cloud`. One commit per change, body "Why: … / What: … / Checked: …", **no Co-Authored-By or "Generated with" lines**. Do not push.

## Checks

`npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, `npx.cmd vitest run --testTimeout=90000 --hookTimeout=90000` with `C:/iverilog/bin` on PATH; `bash -n` on every script; run `bash scripts/linux/setup.sh --check` under Git Bash here and confirm it reports sensibly without failing hard. Write `docs/rounds/2026-11-30-linux-setup.md` with what was built, what only the owner can check on Linux, and questions.
