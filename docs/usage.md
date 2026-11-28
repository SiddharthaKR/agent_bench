# Usage manual: scoring VerilogEval on a model server

Run every command from the repository folder on the scoring machine, in a bash shell.

VerilogEval has 156 problems, split into two parts with no overlap:

| Set | Problems | Meaning |
|---|---|---|
| `dev` | 39 | Used to improve the harness |
| `heldout` | 117 | Never studied; the honest score |
| `all` | 156 | Both together |

**Raw** means the model answers once with no harness. **Harness** means the model works with tools and checks. **Both** runs raw, then the harness, and prints a side-by-side comparison.

## Choosing the model server

| Server | Model | Default seconds per problem |
|---|---|---:|
| `office` | Gemma 4 26B on 172.20.1.126 | 300 |
| `mac-gptoss` | gpt-oss-120b on the Mac Studio | 300 |
| `mac-qwen` | Qwen 27B on the Mac Studio | 300 |

Set the profile in the scoring shell, for example with `export SERVER=mac-gptoss`. For setup, supply the LM Studio OpenAI-compatible URL and the exact loaded model ID. Replace both placeholders below.

```bash
BASE_URL="http://SET-MAC-STUDIO-ADDRESS:1234/v1" MODEL_ID="SET-THE-LM-STUDIO-MODEL-ID" bash scripts/server_setup.sh
```

Setup writes `baseUrl` and `model` under `servers[SERVER]` in `config.local.json`. Repeat for the other profile, then select either with `SERVER=mac-qwen bash scripts/server_run.sh dev both` or the corresponding profile name. The lower-level scoring scripts accept `-s mac-qwen`.

## 1. Once per server: setup

```bash
git pull origin master
```
Open `scripts/server_setup.sh` and set `MODEL_ID` to the exact model name LM Studio shows. Then run:
```bash
bash scripts/server_setup.sh
```

## 2. Quick test first (3 problems, about 5 minutes)

```bash
bash scripts/server_run.sh dev both -r 1 -n 3
```
If this prints a comparison with PASS lines, everything works.

## 3. Ready commands for each case

| Case | Command |
|---|---|
| Dev, raw and harness | `bash scripts/server_run.sh dev both` |
| Held-out, raw and harness | `bash scripts/server_run.sh heldout both` |
| Everything (156), raw and harness | `bash scripts/server_run.sh all both` |
| Dev, raw only | `bash scripts/server_run.sh dev raw` |
| Dev, harness only | `bash scripts/server_run.sh dev harness` |
| Held-out, raw only | `bash scripts/server_run.sh heldout raw` |
| Held-out, harness only | `bash scripts/server_run.sh heldout harness` |
| Held-out, one run instead of three (faster) | `bash scripts/server_run.sh heldout both -r 1` |
| Harness with more time per problem | `bash scripts/server_run.sh dev harness -t 300` |
| Harness with the fpga-fast workflow | `bash scripts/server_run.sh dev harness -w workflows/fpga-fast.json` |

Full results for the deck (dev and held-out separately, one after the other):
```bash
bash scripts/server_run.sh dev both && bash scripts/server_run.sh heldout both
```

## 4. Options

| Option | Default | Meaning |
|---|---|---|
| first word | `heldout` | `dev`, `heldout` or `all` |
| second word | `both` | `raw`, `harness` or `both` |
| `-r N` | 3 | Runs per problem. One run can swing by about 3 problems, so use 3 for dev |
| `-t S` | Server seconds, then 120 | Seconds per problem. Raise it (e.g. 300) if many results say `TIME` |
| `-n N` | all | Only the first N problems, for a quick test |
| `-w FILE` | none | Harness only: run a workflow file instead of the plain agent |

## 5. Rough time on the server

Depends on the model. As a guide from the 12B on a laptop: raw about 20 s per problem, harness about 60 to 80 s.

| Command | Problem runs |
|---|---|
| `dev both` (3 repeats) | 39 x 3 raw + 39 x 3 harness |
| `heldout both` (3 repeats) | 117 x 3 raw + 117 x 3 harness |
| `heldout both -r 1` | 117 raw + 117 harness |

Use `tmux` or `nohup` for long runs so they survive a closed connection:
```bash
nohup bash scripts/server_run.sh heldout both > runs/heldout.log 2>&1 &
tail -f runs/heldout.log
```

## 6. Where the results are

| File | Contents |
|---|---|
| `runs/compare-dev-<time>.txt` | Dev: one row per problem, raw against harness, totals at the end |
| `runs/compare-heldout-<time>.txt` | Held-out: the same |
| `runs/verilog-eval/<time>/` and `runs/verilog-eval-raw/<time>/` | Every problem's files and trace |
| `runs/results.jsonl` | One line per problem run |

## 7. Numbers for the deck (slide 8)

After the raw and the harness runs have finished:
```bash
node scripts/deck_numbers.mjs
```
It takes the newest raw and newest harness run and prints one line per slide 8 row: held-out and dev, raw and harness, with passed, compile errors, time-outs median and 95th-percentile seconds, and mean tool calls per problem when recorded. Type those numbers into the blank column of slide 8.

For older runs, give the folders: `node scripts/deck_numbers.mjs <harness folder> <raw folder>`.

Full dataset, raw and harness run separately, then the numbers:
```bash
bash scripts/server_run.sh all raw
bash scripts/server_run.sh all harness
node scripts/deck_numbers.mjs
```

## Phase 5: cheap-first

Run VerilogEval in cheap-first mode (one raw answer, one check, and the repair agent only on failure):
```bash
SERVER=mac-gptoss bash scripts/server_run.sh dev cheap
SERVER=mac-gptoss bash scripts/server_run.sh heldout cheap
node scripts/deck_numbers.mjs
```
Keep cheap-first as a default only if it beats raw and the plain harness on dev and held-out for that model.

Run the project task set (PyRPL and ZCU208):
```bash
node scripts/project_tasks.ts --source pyrpl=/path/to/pyrpl/fpga --source zcu208=/path/to/ZCU208/base --server mac-gptoss --mode cheap
node scripts/deck_numbers.mjs --project
```

## 8. Common problems

| Message | Fix |
|---|---|
| `Run scripts/server_setup.sh first.` | Do step 1 |
| Many `TIME` verdicts | Add `-t 300` |
| `NO_FILE` | The model never wrote the design file; normal for some problems |
| Connection refused | Start LM Studio's server and load the model |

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
