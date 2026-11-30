# Round 2026-11-30: Linux app setup

## What was built

- `scripts/linux/setup.sh` (`--check` only reports): Node (version read from `package.json` engines), npm, python3, make, g++; the AppImage libraries (libfuse2, libnss3, libatk-bridge2.0, libgtk-3, libgbm, libasound); display check with the ssh tunnel / `ssh -X` advice for a headless server; optional tools (iverilog/vvp, verilator, yosys, Vivado with the `source .../settings64.sh` line, gtkwave, wireshark, tshark, tcpdump, iperf3, sockperf, tmux/screen, ssh, copilot, ollama or LM Studio on :1234). It prints one `apt` and one `dnf` command for what is missing. Without `--check` it then runs `npm ci`, `npm --prefix web ci`, `npm run web:build` and prints the next commands.
- `scripts/linux/build-desktop.sh`: runs the check, `npm run desktop:dist -- --linux AppImage deb`, `chmod +x` on the AppImage, prints files and the `.deb` install command. `--check` runs only the check.
- `scripts/linux/install-desktop-entry.sh`: writes `~/.local/share/applications/agent-bench.desktop` and the icon; `--remove` undoes it. The entry starts the AppImage with `--no-sandbox`.
- `desktop/icarus-path.mjs`: on Linux it now adds `/usr/local/bin`, `/opt/iverilog/bin`, `/snap/bin` etc. for Icarus, and the newest Vivado bin under `/tools/Xilinx`, `/opt/Xilinx` (or `XILINX_VIVADO`), setting `XILINX_VIVADO` like `settings64.sh`. Tests first in `test/desktop-icarus-path.test.mjs`.
- `docs/HOWTO.md`: the Linux part is now a short step list (desktop with a screen; headless server over ssh tunnel). Windows text unchanged. `docs/GUIDE.md` and `web/src/guide/steps.ts` do not mention installing, so no change.

## Found while reading the code (no change needed)

- Terminal panel: `src/pty.ts` already uses `$SHELL`, else `bash`, with `-l`.
- User data: `app.setName("Agent Bench")` gives `~/.config/Agent Bench`.
- Windows-only names are all behind `process.platform === "win32"` checks: `src/tools/exec.ts`, `src/tools/hosts/manager.ts`, `src/workflow.ts`, `src/server/gtkwave.ts`, `src/server/wireshark.ts`, `src/tools/ip/discovery.ts` (already looks in `/tools/Xilinx`, `/opt/Xilinx`), `desktop/launch.mjs`, `desktop/web-build.mjs`. No hard-coded Windows path breaks Linux.
- Vivado is run as plain `vivado -mode batch ...` (`src/command-presets.ts`), so it relies on PATH; the new desktop PATH step covers the menu-started app. The browser version started from a shell with `settings64.sh` sourced already works.

## Checks run on Windows

`tsc --noEmit` (root and web) clean; `web:build` ok; full vitest (excluding `.claude/worktrees`): 204 files, 1406 tests passed; `bash -n` on all three scripts; `setup.sh --check` under Git Bash reports and exits 0; desktop-entry add and `--remove` tried against a temporary data dir.

## Only the owner can check on Linux

1. `bash scripts/linux/setup.sh` on .126 and .187: detections are right (libraries, Vivado path, tools), `npm ci` builds node-pty.
2. `bash scripts/linux/build-desktop.sh` really produces the AppImage and `.deb`. The `.deb` target may need `author` (name and email) and `homepage`/maintainer in `package.json`; electron-builder will say so if it does.
3. The AppImage starts (with `--no-sandbox`; also without it on a machine that allows user namespaces) and the menu entry works.
4. `sudo apt install` of the `.deb` starts without any flag (SUID helper).
5. Menu-started app finds `iverilog` and `vivado` when they are not in the desktop session's PATH.
6. `ssh -L 4600:127.0.0.1:4600` browser version on a headless server.

## Questions for the owner

- Is `--no-sandbox` acceptable for the AppImage menu entry (the renderer window still has `sandbox: true` in its web preferences, but Chromium's own process sandbox is off)? The alternative is `sudo chown root` and `chmod 4755` on the extracted `chrome-sandbox`, which breaks the one-file idea.
- Should the app read `vivado.root` from `config.json`/`config.local.json` to pick the Vivado version, instead of "newest under /tools/Xilinx"? Not done: it needs the config loaded before startup.
- Do you want `libfuse2` treated as required on Ubuntu 22.04+ (now only reported)?
