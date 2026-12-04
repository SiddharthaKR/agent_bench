# Usage manual

## Desktop app

The app is Agent Bench in its own window; the server runs inside it.

Run it from the repository (any OS):
```bash
npm install
npm run desktop
```
The launcher rebuilds `web/dist` first when it is older than `web/src`, so the desktop app and `npm run app` show the same UI.

Build the Linux app on the Linux machine (the AppImage cannot be built on Windows). The scripts in `scripts/linux/` do the steps; the full list with notes is in [HOWTO.md](HOWTO.md#install-on-linux-office-servers-linux-desktop):
```bash
git pull
bash scripts/linux/setup.sh            # check tools and libraries, npm ci, web build (--check only reports)
bash scripts/linux/build-desktop.sh    # AppImage and .deb into dist-desktop/ (to share; no Evals tab)
bash scripts/linux/build-desktop.sh --with-evals   # test build with every Evals tab: Agent Bench-evals-<version>
bash scripts/linux/install-desktop-entry.sh   # AppImage into the app menu (--remove undoes it)
```
The normal build is the one to share: it has no Evals tab behind it. For your own testing, `--with-evals` makes a separate `Agent Bench-evals-<version>` AppImage and `.deb` with every Evals tab (Model quality, RTLLM, CVDP, Project tasks, Model and hardware). It needs the VerilogEval checkout in `external/verilog-eval` (the script prints the `git clone` command if it is missing) and ships `external/rtllm` and `external/cvdp` when present. On the machine it still needs Icarus for scoring, Python for CVDP, and `node` on `PATH` for Model and hardware. To put the test build in the app menu, pass its AppImage: `bash scripts/linux/install-desktop-entry.sh "dist-desktop/Agent Bench-evals-<version>.AppImage"`.

The build needs `python3`, `make` and `g++` for `node-pty`'s native build if no prebuilt binary matches. The menu entry starts the AppImage with `--no-sandbox`; the `.deb` needs no flag. Installers and `dist-desktop/` are never committed or pushed. The Linux build has not been run on the office servers yet.

An app started from the menu does not read your shell profile. On Linux it adds Icarus (`/usr/local/bin`, `/opt/iverilog/bin`, `/snap/bin`) and the newest Vivado under `/tools/Xilinx` or `/opt/Xilinx` to its `PATH`.

Where the installed app keeps your data: `~/.config/Agent Bench` on Linux (`%APPDATA%\Agent Bench` on Windows): sessions and runs, your `config.local.json`, and agents you create or edit. Put the server addresses and model IDs in that `config.local.json`. Other settings kept there: `hosts` for network tests, `cloud` for the private cloud helper, `draftServer` for AI workflow drafts, `mcpServers`, `connectors` for the research agents and `vivado.root` (see [HOWTO.md](HOWTO.md)). The AMD Ross setup goes there too (`ross_vivado` and `ross_docs` in `mcpServers`, `ross.skillsDir`, with full paths on that machine); a Ross run in Project tasks also needs the `opencode` command.

The **ⓘ** button beside the top bar's Model box shows the settings in use: server, model, context length (from `contextTokens` in `config.local.json`, else the length LM Studio loaded the model with, else 32,768), temperature, max reply tokens, and reasoning effort, draft model and step time limit when set. The chat's **Context** figure uses the same context length.

To hide the beginner guides (first-use tour and Workflow tutorial) on a machine, set the environment variable `AGENT_BENCH_GUIDES=off` for the user that starts the app (on Windows: `setx AGENT_BENCH_GUIDES off`, then start the app again).

## Terminal chat

`bench` is a chat with an agent in a terminal. In the app's Terminal tab type `bench`; over ssh run `npm run bench -- --folder <project>` from the checkout. It is not part of the packaged app. See the README.

## Evaluation benchmarks

For VerilogEval, RTLLM, CVDP, project tasks, evaluation reports, and hardware performance benchmarks, see [examples/eval/README.md](../examples/eval/README.md). The Evals tab works when the app runs from the checkout (`npm run app` or `npm run desktop`) and in the `--with-evals` desktop build; the normal installed app leaves it out. On a server without a screen, run `npm run app -- --folder <project>` there and open it through `ssh -L 4600:127.0.0.1:4600 <user>@<server>` at http://localhost:4600.
