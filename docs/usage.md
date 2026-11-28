# Usage manual

## Desktop app

The app is Agent Bench in its own window; the server runs inside it.

Run it from the repository (any OS):
```bash
npm install
npm run desktop
```

Build the Linux app on the office Linux server (the AppImage cannot be built on Windows). The Linux build needs `python3`, `make` and `g++` for `node-pty`'s native build if no prebuilt binary matches:
```bash
git pull
npm install
npm run desktop:dist
```
The AppImage (and a .deb) land in `dist-desktop/`. Make it runnable with `chmod +x "dist-desktop/Agent Bench-<version>.AppImage"` and start it. Installers and `dist-desktop/` are never committed or pushed.

Where the installed app keeps your data: `~/.config/Agent Bench` on Linux (`%APPDATA%\Agent Bench` on Windows): sessions and runs, your `config.local.json`, and agents you create or edit. Put the server addresses and model IDs in that `config.local.json`.

To hide the beginner guides (first-use tour and Workflow tutorial) on a machine, set the environment variable `AGENT_BENCH_GUIDES=off` for the user that starts the app (on Windows: `setx AGENT_BENCH_GUIDES off`, then start the app again).

## Evaluation benchmarks

For VerilogEval, RTLLM, CVDP, project tasks, evaluation reports, and hardware performance benchmarks, see [examples/eval/README.md](../examples/eval/README.md).
