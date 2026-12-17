# How-tos

Each task below gives the exact files to edit and the test to add. Keep changes small and run `npx vitest run` after each edit. On Windows, `npm run test:windows -- <test-file>` also discovers native Git Bash and Icarus and uses the suite's integration-test timeouts; omit the file for the complete suite.

## Add a model server

For LM Studio endpoints (normally port 1234), one configured server can expose many loaded models. Select the server in the top bar, then choose one of the models LM Studio has loaded right now (from its `/api/v0/models`, which marks each downloaded model loaded or not; embedding models are left out, and an LM Studio without that API falls back to `/v1/models`). The configured `model` is selected when it is loaded. After loading or unloading models, open **Settings** and select **Scan LM Studio models**. Scanning is manual; the app does not poll the endpoint in the background. A reachable empty list shows **No model loaded** and prevents new model work. If the endpoint is unreachable, the configured model remains as the offline fallback.

1. Open `config.local.json` in the repo root (or `<userData>/config.local.json` for the packaged desktop app; `config.json` holds the shared defaults).
2. Add an entry under `"servers"` with `baseUrl`, `model`, and optional `draftModel`, `temperature`, `seconds`, `maxTokens`, `contextTokens`, and `extra`.
   **Context length:** `contextTokens` is the budget a chat or workflow trims its history to, and the second number of the chat's **Context** figure. Leave it out on an LM Studio server and Agent Bench reads the length the model is loaded with (`loaded_context_length` in `/api/v0/models`) when the session starts. Without either, it uses 32,768 (`DEFAULT_CONTEXT_TOKENS` in [`src/context.ts`](../src/context.ts)). Set it when LM Studio is unreachable at start, or to trim earlier than the loaded length.
   **Check what is in use:** the **ⓘ** button beside the top bar's Model box lists the server, model, context (and where it came from), temperature, max reply tokens, and reasoning effort, draft model and step time limit when set ([`web/src/ModelInfo.tsx`](../web/src/ModelInfo.tsx)).
3. **Speculative decoding (LM Studio only):** turn on **Speculative decoding when compatible** in Settings (off by default). When `draftModel` is set on an LM Studio server, Agent Bench checks once per server/model/draft pair that the draft model is listed and accepted by a tiny request, then sends `draft_model` and shows `draft on` beside Speed. If incompatible or unreachable, it falls back without `draft_model` and logs `Draft model off: not compatible with <model>` once. When `draftModel` is unset on an LM Studio server, a smaller same-family model may be shown as `Suggested draft: <model>` for you to accept explicitly.
   **Tool-call compatibility:** Agent Bench asks every model for `@tool` blocks, and also accepts the native formats models fall back to: the server's `tool_calls` field (Gemma), Qwen/Hermes `<tool_call>{json}`, Qwen3-Coder `<function=…><parameter=…>`, Mistral `[TOOL_CALLS]`, Llama `<|python_tag|>`/bare `{"name","parameters"}`, DeepSeek tool tokens and gpt-oss Harmony `to=functions.NAME` ([`src/native-calls.ts`](../src/native-calls.ts)). With an empty visible reply, a call written only at the end of the reasoning is used. For gpt-oss, if calls still go missing, lower `"extra": { "reasoning_effort": "medium" }`.
   **Check a new model live:** `npx tsx scripts/tool-call-smoke.ts <server-name>` sends three one-step requests (read, write with file text, compile) and reports how many valid tool calls came back.
4. Restart the server or open a new session; `createEngine` in [`src/engine.ts`](../src/engine.ts) reads `config.local.json` via `loadConfig` in [`src/config.ts`](../src/config.ts).
5. **Test:** Add a case in [`test/model.test.ts`](../test/model.test.ts) or [`test/speculative.test.ts`](../test/speculative.test.ts) if you add a new `ServerConfig` option or request field.

## Add a host for network tests

1. Open `config.local.json` in the repo root (or `<userData>/config.local.json` for the desktop app; `config.json` holds shared defaults, and `hosts` entries merge by name).
2. Add an entry under `"hosts"`:
   ```json
   "hosts": {
     "sender": { "ssh": "lab-a", "role": "traffic generator" },
     "dpu": { "ssh": "bf3-oob", "role": "BlueField", "allow": ["doca_flow"] },
     "local": { "role": "local machine" }
   }
   ```
   - `"ssh"` points to an alias in your `~/.ssh/config` (keys, jump hosts, and ports live there; never store passwords).
   - Omit `"ssh"` to run commands on the local machine Agent Bench runs on.
   - `"allow"` lists extra command prefixes that run without asking. Always-refused commands (`reboot`, `shutdown`, `poweroff`, `halt`, `init 0`/`6`, `systemctl reboot|poweroff|halt`, writes to `/sys/bus/pci/**/reset` or `remove`) are blocked even with `"allow"`.
3. **One server with two NIC ports cabled together:** put one port in a Linux network namespace (`ip netns`) so traffic crosses the wire instead of routing internally. Commands run via `ip netns exec <ns> <cmd>` are classified by the inner `<cmd>`.
4. Enable `host_run`, `host_start`, `host_logs`, `host_send`, `host_wait`, `host_stop`, and `host_fetch` (or the measurement tools `net_iperf`, `net_counters`, `net_capture`, `net_latency`, and `net_expect` under **Built-in → Network**) on an agent from **Agents** → **+ Add tool** (off by default on `fpga` and `dpu`).
5. **Run an iperf3 test:** once two hosts (or one host with two ports, putting one port in a network namespace via `clientNetns` / `serverNetns` so traffic crosses the wire) are configured, call `net_iperf` (`client`, `server`, `target`, `time`, `parallel`), optionally bracketed by `net_counters` (`action: "start"` / `"stop"`), and check expectations with `net_expect` (`result: "last"`, `rules: "throughput >= 90 Gbit/s"`).
6. **Test:** [`test/hosts-config.test.ts`](../test/hosts-config.test.ts), [`test/hosts-safety.test.ts`](../test/hosts-safety.test.ts), [`test/hosts-tools.test.ts`](../test/hosts-tools.test.ts), [`test/hosts-ask.test.ts`](../test/hosts-ask.test.ts), and [`test/net-tools.test.ts`](../test/net-tools.test.ts).

## Compare two network test runs

1. Run a network measurement tool (`net_iperf`, `net_counters`, `net_capture`, `net_latency`, or `net_expect`) in the Work chat or a workflow step.
2. Expand the collapsed results card and click **Save run**. Give it a short name (default is tool + time); it writes `net-results/<name>.json` in your project. Unsaved runs are not written to disk.
3. Run your second test (for example after tuning or changing the app) and click **Save run** with a second name.
4. Open either `net-results/*.json` file from the project file tree. The editor opens the full-size results view.
5. Choose the other file from **Compare with…** to see side-by-side total bars, overlaid throughput-over-time lines, a table with numeric differences and % change, and side-by-side counters.
6. For a capture whose pcap was copied with `host_fetch` into `.agentbench/fetched/`, click **Open in Wireshark** (controlled by `wireshark` in `config.local.json` and the **Wireshark button** switch in Settings).

## Add a project command and make it an agent tool

1. Open `project.json` in your project folder (or create it from the UI's Project Commands panel).
2. Add an entry under `"commands"` with `"run"` (and optional `"label"` and `"seconds"`), using a lowercase name matching `COMMAND_NAME_RE` (`^[a-z][a-z0-9_-]{0,31}$`).
3. Add that command name to `"agentTools"` in `project.json` so [`src/project-tools.ts`](../src/project-tools.ts) (`buildProjectCommandTools`) exposes it as a zero-argument tool in sessions.
4. For a reusable Vivado/HLS Tcl preset, add it to `PRESET_DEFINITIONS` in [`src/command-presets.ts`](../src/command-presets.ts).
5. **Test:** Add a test in [`test/project-tools.test.ts`](../test/project-tools.test.ts) or [`test/project.test.ts`](../test/project.test.ts).

## Run checks on your own code

For a SystemVerilog project with reference vectors, select **Check RTL against reference vectors** in Workflows. Set `golden`, `lint`, and `sim` in the project's `project.json` to your existing vector generator, linter, and self-checking simulation. The graph runs them in that order and stops on the first failure. Use the failed step's output to find the affected case and its simulator log.

A command that reports its verdict reliably through its process exit code can set `"exitCodeOnly": true` in its `project.json` command object. This is useful for scripts that emit JSON with keys like `"failed": []` on a successful run. Use the default output checks for tools that can print a failing result and still exit zero.

When you wrote the RTL yourself and just want Agent Bench to run simulation, synthesis, and timing on it, pick one of the three ready workflows:

- **Check my design — tell me if it fails** (`check-design`): runs `sim`, `synth`, and `timing` with no AI step and stops on the first failure. Use this when you only want the tool output and verification card.
- **Check my design — AI explains a failure** (`check-design-explain`): skips the `explain` step while checks pass; if one fails, the `fpga` agent inspects the error and files (read-only, all files locked under `./`), explains the likely cause and suggests a fix, then pauses so you can edit the code and press **Continue**.
- **Check my design — AI fixes a failure** (`check-design-fix`): skips the `fix` step while checks pass; if one fails, the `fpga` agent makes the smallest fix (with `tb/` and `constraints/` locked via `tb` and `constraints` variables) and reruns the checks. Tick **Pause for me after this step** on `fix` if you want to review each change before the checks rerun.

Select a failed node in **Graph**, or find it in **Steps**, to see the first reported failure. **Open source** jumps to the reported line when Bench can resolve it to a project file. The repair agent receives the same failure and nearby source lines when available. Open **Repair changes** on the agent's attempt to review edits made with `write_file` or `replace_lines`. On the check node, use the **Attempt** selector to compare the failed check with its rerun.

All three workflows use `sim`, `synth`, and `timing` from `project.json` in your project folder (the same names the Vivado project template creates):

```json
{
  "commands": {
    "sim": {
      "run": "iverilog -g2012 -o .build/sim.vvp src/top.sv tb/tb_top.sv && vvp .build/sim.vvp",
      "label": "Sim (Icarus)",
      "seconds": 120
    },
    "synth": {
      "run": "vivado -mode batch -source scripts/build.tcl",
      "label": "Build & Synth",
      "seconds": 3600
    },
    "timing": {
      "run": "vivado -mode batch -source scripts/check_timing.tcl",
      "label": "Timing check",
      "seconds": 600
    }
  }
}
```

Workflow command steps fail on a non-zero exit code or a `FAIL`/`ERROR`/`MISMATCH` output line. Because Vivado `report_timing_summary` normally exits 0 even when timing misses, make your `timing` Tcl script exit with code 1 when WNS is negative so the workflow sees the failure:

```tcl
open_project ./vivado_proj/fpga_proj.xpr
open_run impl_1
report_timing_summary -file reports/timing_summary.rpt
set wns [get_property SLACK [get_timing_paths -max_paths 1]]
if {$wns < 0} {
  puts "ERROR: timing missed (WNS = $wns ns)"
  exit 1
}
exit 0
```

## Set the Vivado install root (`vivado.root`)

1. Open `config.local.json` in the repo root (or `<userData>/config.local.json` for the desktop app; `config.json` has `"vivado": { "root": "" }`).
2. Set `"vivado": { "root": "C:/AMDDesignTools/2025.2" }` (either the parent install folder containing `Vivado/` or the `Vivado` folder itself).
3. When `vivado.root` is empty, [`src/tools/ip/discovery.ts`](../src/tools/ip/discovery.ts) checks `XILINX_VIVADO`, `vivado` on `PATH`, and the newest version under `C:/AMDDesignTools`, `C:/Xilinx`, `/tools/Xilinx`, or `/opt/Xilinx`.

## Add a built-in tool (`ToolSpec`)

1. Create `src/tools/<name>.ts` exporting a `ToolSpec` object (`name`, `summary`, `args`, optional `body`, and `run(args, ctx)`), keeping paths inside `ctx.workspace` with `resolveInWorkspace` from [`src/tools/paths.ts`](../src/tools/paths.ts).
2. Import the tool and add it to `ALL_TOOLS` in [`src/tools/index.ts`](../src/tools/index.ts).
3. If the tool is read-only and safe in plan mode, add its name to `READ_ONLY_TOOLS` in [`src/session.ts`](../src/session.ts).
4. Enable the tool by adding its name to `"tools"` in the relevant `agents/<id>/agent.json`.
5. **Test:** Add unit tests in `test/<name>.test.ts` (see [`test/tools.test.ts`](../test/tools.test.ts) for examples using a fake `Exec`).

## Add a skill or import one

### Add a skill by hand

1. Create `agents/<id>/skills/<skill-name>.md` (lowercase letters, digits, hyphens).
2. Write short, concrete rules in Markdown.
3. Optionally list `"<skill-name>"` in `agents/<id>/agent.json` under `"skills"` if you want it pre-selected, or let the agent load it via `use_skill`.
4. **Test:** Add a check in [`test/skills.test.ts`](../test/skills.test.ts) if you change skill discovery or validation.

### Import a skill

1. Open the **Agents** screen in the UI, select an agent, and click **Import skill** (backed by `discoverSkillsFromPath`, `discoverSkillsFromGit`, and `importSkills` in [`src/skill-import.ts`](../src/skill-import.ts)).
2. Provide a folder path, a `SKILL.md` file, or a git URL.
3. Review the preview, resolve any name conflict (`replace` or `rename`), and import.
4. **Test:** Add import edge cases in [`test/skill-import.test.ts`](../test/skill-import.test.ts).

## Add an MCP server

1. Open the **Agents** screen, select an agent, and add an MCP server from the form or paste a Claude (`mcpServers`) / VS Code (`servers`) JSON block (parsed by `parseMcpJson` in [`src/mcp.ts`](../src/mcp.ts)).
2. An MCP server can also be a web address (`"url": "http://…"`, MCP Streamable HTTP; for example AMD Ross's offline document search); for a web server `env` values are sent as HTTP headers (put secrets in `config.local.json`). SSE-only servers are not supported.
3. Click **Test** (`testMcpConnection` in [`src/mcp.ts`](../src/mcp.ts)) to verify the command or web address and inspect its tools.
4. Enable only the tools the agent needs so local models stay fast.
5. Put any secret environment variables (`envKeys`) in `config.local.json` rather than `agent.json`.
6. **Test:** Add config or session cases in [`test/mcp-config.test.ts`](../test/mcp-config.test.ts) or [`test/mcp-session.test.ts`](../test/mcp-session.test.ts).

## Add an MCP server to the library

1. Add an entry to `"mcpServers"` in `config.local.json` (or `config.json` for shared defaults) with `name`, `command` and `args` (or `"url": "http://…"` for an MCP Streamable HTTP web server; `env` values become HTTP headers and SSE-only servers are not supported), optional `env` / `envKeys`, and optional `enabled` (`true` by default). Alternatively, click **New MCP server…** in the **Agents** screen to save it to `config.local.json` and attach it in one step.
2. Attach a library server to an agent from the **Agents** screen using **+ Add MCP**, or add `{ "use": "<name>", "enabled": true }` under `"mcp"` in `agents/<id>/agent.json`.
3. Secret values in `env` stay in `config.local.json` and are never sent to the browser (`sanitizeMcpLibrary` in [`src/config.ts`](../src/config.ts)).
4. **Test:** Add library merge, sanitization, or `{ "use": "..." }` resolution cases in [`test/mcp-config.test.ts`](../test/mcp-config.test.ts) or [`test/mcp-session.test.ts`](../test/mcp-session.test.ts).

## Use AMD Ross in Agent Bench

AMD Ross (`github.com/Xilinx/ross-ai-assistant`, MIT licence) adds Vivado and Vitis how-to guides, a Vivado connection, and AMD document search to Agent Bench. It brings no AI model of its own.

1. **Where things run:** Your Mac runs only the AI models (LM Studio). The Linux server runs Agent Bench, Vivado (2020.2 or newer), and Ross.
2. **Get Ross on the Linux server:** Clone the repository on the Linux server: `git clone https://github.com/Xilinx/ross-ai-assistant`.
3. **Import the how-to guides:** Open the **Agents** screen, select `fpga`, click **Import skill**, and paste the cloned folder path or `https://github.com/Xilinx/ross-ai-assistant` ([`src/skill-import.ts`](../src/skill-import.ts)). Pick the guides you want, such as `vivado-rtl-lint`, `vivado-simulate-rtl`, `vivado-timing-methodology-checks`, `vivado-ip-configurator`, `hls-optimize`, and `hls-run-flow`.
4. **Connect the Ross Vivado server:** On the **Agents** screen for `fpga`, click **New MCP server…** and choose **Local command**. Enter the command from Ross's install guide plus `--stdio-bridge`. Click **Test connection** to check the tools, then turn on only `vivado_execute`, `vivado_status`, and `vivado_log_messages` to start with (Agent Bench uses at most 12 tools per server, and fewer tools keep models on track).
5. **Set up offline document search:** Start Ross's **local knowledge base** in Docker on the Linux server as Ross's local KB guide explains (CPU only, no network use at run time; uses the 3–4 GB package from your AMD account and takes about 10 minutes on first start to import documents). Then click **New MCP server…** on `fpga`, choose **Web address**, and enter `http://127.0.0.1:8080/mcp/doc-search` (port 8080 by default). Click **Test connection**; it should list `vivado_doc_search`. **Warning: do not use AMD's cloud search for questions about the private target RFSoC board** (cloud search sends question text to AMD); use only the local knowledge base.
6. **Use Ross in a workflow:** After the simulate step, add an `agent` step whose task names the guide, for example: `"Use the vivado-rtl-lint skill on {design}, fix what it reports, then stop."` Name the guide in the task because small models often skip skills and search tools and answer from memory otherwise.
7. **Fair test (2×2):** Compare OpenCode and your Agent Bench workflow, each with and without Ross, changing one thing at a time (same model, tasks, time limit, isolated workspace, private checker, and repeats).
   - Set Ross up once in `config.local.json` (OpenCode reads Ross from here, and Agent Bench shares the same MCP library entries):
     ```json
     {
       "mcpServers": [
         { "name": "ross_vivado", "command": "node", "args": ["/path/to/ross-vivado.mjs", "--stdio-bridge"] },
         { "name": "ross_docs", "command": "", "args": [], "url": "http://127.0.0.1:8080/mcp/doc-search" }
       ],
       "ross": {
         "skillsDir": "/path/to/ross-ai-assistant/skills",
         "skills": ["vivado-rtl-lint", "vivado-simulate-rtl"]
       }
     }
     ```
   - In Agent Bench: open **Agents**, copy `fpga` as `fpga-ross`, click **+ Add MCP** to attach `ross_vivado` and `ross_docs` from the library, and import the guides. Then open **Workflows** and save a copy of your workflow whose steps use `fpga-ross`.
   - Run all four cells one after another:
     ```bash
     bash examples/eval/scripts/ross_grid.sh -s mac-qwen -t 600 -r 2 --workflow my-flow --workflow-ross my-flow-ross
     ```
   - Read the table: **B vs A** shows whether Ross helps OpenCode; **D vs C** shows whether Ross helps your workflow. Keep Ross only if more tasks pass, and write the result in `docs/rounds/`.
   - Known differences: OpenCode gets all Ross Vivado tools while your Agent Bench agent gets the ones you switch on; OpenCode has no workflows.

## Add a workflow, and a new workflow step type through the plug-in hook

### Add a workflow

1. Create `workflows/<id>.json` (id matching `^[a-z0-9][a-z0-9_-]{0,63}$`) with `"id"`, `"name"`, `"task"`, optional `"vars"` and `"protect"`, and `"steps"` (`agent`, `command`, or `special`).
2. Use `onFail` (`{ "goTo": "<step-id>", "maxRounds": N }`) for retry loops, or `"parallel": "<group>"` across different servers.
3. Run it from the **Workflows** screen or with `npm run workflow -- <id> <folder> "<task>"`.
4. **Test:** Add validation or execution cases in [`test/workflow.test.ts`](../test/workflow.test.ts).

### Add a new workflow step type through the plug-in hook

1. Add the step type string to `SpecialStep` in [`src/shared/api.ts`](../src/shared/api.ts) and allow it in `validateWorkflow` in [`src/workflow.ts`](../src/workflow.ts).
2. Implement the step handler in your plug-in's `runSpecial(step, vars, signal)` function and pass it to `engine.createSpecialWorkflowRun(request, runSpecial)` (see [`src/engine.ts`](../src/engine.ts) and [`examples/eval/plugin.ts`](../examples/eval/plugin.ts)).
3. **Test:** Add a `validateWorkflow` and `createWorkflowRun` test with a fake `runSpecial` in [`test/workflow.test.ts`](../test/workflow.test.ts).

## Add a starter

1. Add the new `StarterId` to [`src/starters/types.ts`](../src/starters/types.ts).
2. Add a template builder function in [`src/starters/templates.ts`](../src/starters/templates.ts) returning `StarterFileEntry[]`.
3. Add detection logic in [`src/starters/detect.ts`](../src/starters/detect.ts) if the starter should recognize existing folders.
4. Register the `StarterInfo` entry in `STARTERS` and wire its builder in `planStarterFiles` in [`src/starters/index.ts`](../src/starters/index.ts).
5. **Test:** Add plan, conflict, and apply tests in [`test/starters.test.ts`](../test/starters.test.ts) and UI logic tests in [`web/src/starters/starters.test.ts`](../web/src/starters/starters.test.ts).

## Add a board/part preset

1. Open [`src/starters/types.ts`](../src/starters/types.ts).
2. Add `{ part: "<xilinx-part-string>", label: "<Board Name> (<part>)" }` to `BOARD_PRESETS` (`PART_PRESETS` updates automatically from `BOARD_PRESETS`).
3. **Test:** Add or update a preset check in [`test/starters.test.ts`](../test/starters.test.ts) so the new part renders into generated Tcl and `project.json` files.

## Add an example folder that can be deleted safely

1. Create `examples/<name>/` with its own `README.md`, scripts, workflows, and tests.
2. Keep core `src/` and `web/src/` free of direct imports from `examples/<name>/`.
3. If the example needs server routes or extra workflows, expose a `register*` function in `examples/<name>/plugin.ts` and load it conditionally with `existsSync` in [`src/server/main.ts`](../src/server/main.ts) (the same pattern as `examples/eval/plugin.ts`).
4. If the example adds a UI panel, register it via `import.meta.glob` in `web/src/` (the same pattern as [`web/src/eval-plugin.ts`](../web/src/eval-plugin.ts)).
5. **Test:** Add tests under `examples/<name>/test/` and verify core tests still pass if the folder is absent (see [`test/eval-isolation.test.ts`](../test/eval-isolation.test.ts)).

## Add a user setting (gear menu)

1. Add the field and its default to `Settings` and `DEFAULT_SETTINGS` in [`web/src/settings.tsx`](../web/src/settings.tsx); read it in `parseSettings` so old saved settings keep working.
2. Add its switch to `SettingsMenu` in the same file, with a one-line `title` that says what it does.
3. Use it in a screen through `props.settings` (every screen gets it via `ScreenProps` in [`web/src/App.tsx`](../web/src/App.tsx)).
4. **Test:** extend [`web/src/settings.test.ts`](../web/src/settings.test.ts) (default, parsing, the menu shows it).

## Turn the beginner guides off for a setup

1. Set `AGENT_BENCH_GUIDES=off` (also `0`, `false`, `no`) in the environment of the user that starts the app, for example `setx AGENT_BENCH_GUIDES off` on Windows, then restart the app.
2. This hides the first-use tour, its **Guide** button and the **Workflow tutorial** for everyone on that setup (`guidesEnabled` in [`src/config.ts`](../src/config.ts)); a user can also turn them off for themselves in Settings.
3. **Test:** [`test/guides-switch.test.ts`](../test/guides-switch.test.ts).

## Command output and Vivado log digest

1. `run_shell` ([`src/tools/run_shell.ts`](../src/tools/run_shell.ts)) and project command tools ([`src/project-tools.ts`](../src/project-tools.ts)) trim normal command output to the last 80 lines.
2. When **Vivado log digest** is on (the default in [`web/src/settings.tsx`](../web/src/settings.tsx)) and a Xilinx tool (`vivado`, `vitis`, `vitis_hls`, `v++`, `xsim`, `xelab`, `xvlog`, `xvhdl`, `xsct`, `xsdb`, or `make`/scripts with Vivado banners or `ERROR: [` / `CRITICAL WARNING: [` lines) outputs more than 80 lines, [`src/tools/xilinx_digest.ts`](../src/tools/xilinx_digest.ts) writes the full output to `.agentbench/logs/<tool>-<timestamp>.log` and returns a header with counts plus deduplicated errors, critical warnings, assertions, timing lines, and the last 10 lines.
3. **Test:** [`test/xilinx-digest.test.ts`](../test/xilinx-digest.test.ts) using fixtures in `test/fixtures/xilinx-logs/`.

## Set up model escalation

1. Add `"escalate": ["<server-name>", ...]` to `agents/<id>/agent.json` or to an `"agent"` step in a workflow JSON file. Each entry must name a server in `config.json` / `config.local.json`.
2. In the app, open **Settings** (gear icon) → **Harness** and turn on **Escalate to a bigger model** (off by default).
3. During an agent run (chat session, workflow agent step, or `npm run agent`), after 2 failed check tool results (`compile`, `run_sim`, `lint`, `check`, `judge`, `timing`, `synth`, Vivado commands, or project command tools), the run checks `/models` on each candidate server in order, skips any unreachable or unloaded server, switches to the first reachable one with the full history, and stays on it until the end of the run.
4. **Test:** [`test/escalate.test.ts`](../test/escalate.test.ts).

## Set up the private cloud helper

1. **Switch:** the gear menu, Harness group, **Cloud helper** (off by default; off means the `ask_cloud` tool is absent). The provider settings live under `cloud` in `config.local.json` ([`src/shared/cloud.ts`](../src/shared/cloud.ts)).
2. **Copilot CLI (main way):** install and sign in to the GitHub Copilot CLI yourself, then set `"cloud": { "provider": "copilot-cli" }`. [`src/cloud/providers.ts`](../src/cloud/providers.ts) runs `copilot --silent --available-tools=__none__ --prompt=<text>` in a new empty temporary folder that is deleted afterwards, with a 90 second limit. Use `cloud.copilot.command` and `cloud.copilot.args` if your install differs.
3. **Gemini:** set `"provider": "gemini", "gemini": { "model": "<model>" }` and put the key in the `GEMINI_API_KEY` environment variable (or name another with `apiKeyEnv`). **GitHub Models** is the fallback: `githubModels: { model, tokenEnv }`. Keys are never written to the log or the trace.
4. **Redaction list:** gear menu, **Edit redaction list…**. Kinds (modules and signals, addresses, hosts, paths, part numbers) can be switched off; add your own words; the keep list is never replaced. Saved as `cloud.redaction` in `config.local.json`. Placeholders (`MOD_1`, `ADDR_2`) are mapped back in the reply.
5. **Policy:** `cloudPolicy` in `project.json`: `never` (the tool refuses), `ask` (default; preview with Send, Edit, Cancel) or `auto` (no preview, still redacted and logged).
6. **Log:** `.agentbench/cloud-log.jsonl` in the project. **Tests:** `test/cloud-*.test.ts`; they use a fake runner and fake HTTP, never the real service.

## Set up the FPGA factory for a new board

The shared runner is board-neutral. Everything about one board lives in one project folder. Copy [`examples/factory/kcu116-press-counter/`](../examples/factory/kcu116-press-counter/) (or [`scu35-capture/`](../examples/factory/scu35-capture/)) and change the files below. Do not edit `src/` or `workflows/` for a board.

For an empty, board-neutral starting point, create it from the app: in the Work screen choose **New project**, pick a folder, choose the **Factory project** starter (optionally a part preset, which fills `<PART>` in `checks/build.tcl`), and apply. Then open **Workflows**, pick the `Board-neutral factory project` workflow and type your task. There is no separate CLI command; the HTTP route behind the dialog is `POST /api/starters/apply` with `starter: "factory-project"`. The files, placeholders and the six simple first tasks are written into the new folder's `README.md`. The starter's files live in [`src/starters/factory-files.ts`](../src/starters/factory-files.ts); [`test/factory-template.test.ts`](../test/factory-template.test.ts) checks them.

To try the populated example, choose **KCU116 press counter (Factory)** in the same dialog. Use a fresh folder, preview the files, then apply. In **Workflows**, open its `workflow.json` and run with Icarus and Vivado configured. The starter uses the KCU116 v1.5 pin assignments and 300 MHz clock. It copies the public checks and unfinished RTL from the [KCU116 fixture](../examples/factory/kcu116-press-counter/TASK.md).

1. **Folder layout** (as in the KCU116 example): `TASK.md`, `project.json`, `workflow.json`, `factory/goal.json`, `board/` (wrapper and constraints), `rtl/` (the starter stubs the agents edit), `checks/` (the executable gates).
2. **`TASK.md`:** state the behavior, the module and port contract to preserve, and the board facts the agents may not change (clock, reset, pins, synchronizers). Cite where each fact came from.
3. **Board files.** `board/board.xdc` holds the pin and clock constraints, taken from the vendor board definition for the exact board revision. `board/top.sv` is the wrapper with the clock buffer, synchronizers and a disconnected output the agent must connect. The target part is not a `project.json` field in the examples. It is set in the Vivado script `checks/build.tcl` (`synth_design -part ...`), so set it there.
4. **`project.json`:** `commands` names each check. A string is run as written. `{ "run": "...", "exitCodeOnly": true }` uses only the exit code. The `factory` block sets the run's wall-time budget and ladder size:
   ```json
   {
   	"commands": {
   		"simulate": "node checks/simulate.mjs",
   		"implementation": { "run": "node checks/implementation.mjs", "exitCodeOnly": true }
   	},
   "factory": { "wallSeconds": 900, "maxAttempts": 5 },
   "facts": [{ "id": "part", "source": "checks/build.tcl", "pattern": "-part\\s+(\\S+)" }]
   }
   ```
   Factory checks are project-owned `node checks/<driver>.mjs` drivers with literal arguments. To add a backup model for takeover, add `factory.servers` (see `examples/factory/stream-counter/README.md`).
   `facts` is optional. Each entry names a required project fact, its source file and a regular expression whose first capture group is the value. Unresolved facts pause for an answer in checkpointed mode and otherwise fail before workers start; the run records values and sources.
5. **`workflow.json`.** Set `"factory": { "version": 1, "goal": "factory/goal.json", "mode": "yolo" }` and list everything the agents must not edit in `protect` (`TASK.md`, `workflow.json`, `project.json`, `factory`, `checks`, the constraints file).
   - **Agent steps** (`"type": "agent"`) declare the files they own in `outputs`, for example `{ "name": "wrapper", "kind": "hdl_source", "path": "board/top.sv", "required": true }`. Failure routing matches an error's source file to these `outputs[].path` values, so declare every file the step may change. Set `tools` and `maxSeconds` per step.
   - **Command steps** (`"type": "command"`) use `projectCommand`, `timeoutSec` and `onFail`:
     ```json
     "onFail": { "goTo": "develop", "maxRounds": 4, "routeByOutput": true }
     ```
     Add `vcd: "checks/dump.vcd"` to a command step, or to its `project.json` command definition, to include a bounded trace near the first assertion time when that check fails.
     With `routeByOutput`, a failure is sent to the agent that owns the file named in the first error. `goTo` is the fallback when ownership is missing or ambiguous.
   - **Retry and fallback.** In the agent step, open **Model & lookup options → Retry & fallback options**. Set a **Fallback model** to keep the primary endpoint, or select a **Fallback server** and optionally a model on it. Leaving the model blank on a selected server uses that server's default. The **Retry time limit** applies after a failure route returns to the step. The runner uses the fallback after a timeout, no saved change, or a repeated check failure. Other retries keep the primary route. In JSON these fields are `retry.server`, `retry.model`, and `retry.maxSeconds`. A check's **Flow & retry options** controls which step it retries and the round limit.
   - **HDL compile-after-edit.** Factory steps with an `hdl_source` output enable the existing compile-after-edit switch by default. Set `compileAfterEdit: false` on a step to turn it off; the run-wide false switch also takes precedence. This lets the worker see syntax failures immediately after saving HDL.
   - **Unsaved reply recovery.** If the worker made no saved edit and its reply contains one complete HDL module whose name matches an owned HDL output filename, the runner saves that module and records `recovered code from the reply`. Any saved edit disables this recovery. The project's checks still decide whether the result is accepted.
   - **Run accounting.** `run.json` stores model-call counts on each factory attempt and a `factory.modelCalls` run total.
   - Set `cheapFirst: true` on an agent step to try it once before the supervised fallback ladder. The default is off.
6. **`factory/goal.json`:** `goalChecks` lists the command step ids that must pass on the published revision. `requirements` maps each plain-language requirement to the checks that prove it:
   ```json
   { "goalChecks": ["simulation", "implementation"],
     "requirements": [{ "id": "filter", "text": "...", "checks": ["simulation"] }] }
   ```
7. **Budgets.** Size `maxSeconds` (agent step), `timeoutSec` (command step) and `factory.wallSeconds` (whole run) for the model and machine you run on. A slow local model or a Vivado run that shares the GPU or CPU with inference can exceed a budget that a fast server meets. Measure a known-good run first, then set the limits above it.
   In `config.json`, a server may set `timeScale` (for example `0.5` or `1.5`) to multiply agent, command and factory wall budgets when that model is selected. Project values remain the base values. Set `think: false` to send the Ollama-compatible `think: false` request option. Both fields are optional and default to current behavior.
   **Factory panel.** Open the workflow on the **Workflows** screen: a workflow with a `factory` block shows a **Factory** panel below the workflow card. It edits these `workflow.json` fields, so you do not need to hand-edit them:
   - **Mode** (`factory.mode`), **Error hints** (`factory.errorHints`; off stores `false`, and `--error-hints` / `--no-error-hints` on the CLI still win).
   - **Time scale** (`factory.timeScale`, at least 0.25) and **Disable thinking** (`factory.think: false`). They replace the server profile's `timeScale` / `think` for this workflow's factory runs; leave them unset to follow the profile.
   - Per step: **Try one plain attempt first** (`cheapFirst`) and the fallback server/model options for agent steps; **Send failures to the file's owner** (`onFail.routeByOutput`) and **Waveform file (VCD)** (`vcd`, preferred over the project command's) for command steps. These controls live only in the panel for factory workflows.
   - **Board facts** (`factory.facts`: `id`, `source`, `pattern`), merged with `project.json` `facts`; a workflow entry wins on id. After a run each fact shows its value or "missing".
8. **Tool paths.** The check drivers read `FACTORY_VIVADO`, `FACTORY_IVERILOG` and `FACTORY_VVP`, and fall back to `vivado`, `iverilog` and `vvp` on `PATH`:
   ```powershell
   $env:FACTORY_VIVADO = 'C:/AMDDesignTools/2025.2/Vivado/bin/vivado.bat'
   ```
   ```bash
   export FACTORY_VIVADO=/tools/Xilinx/Vivado/2025.2/bin/vivado
   ```
9. **Run it** from the repo root:
   ```powershell
   $fixture = 'examples/factory/<your-board-project>'
   npm run workflow -- --workflow "$fixture/workflow.json" --folder $fixture --task-file "$fixture/TASK.md" --server local --model <model-name> --no-pause
   ```
   `--server` and `--model` are the model server and model to use. `--no-pause` passes pauses automatically. Resume a saved run with `npm run workflow -- --resume <run-id>`.
10. **Write an independent judge** outside the project folder, so the agents never see it. Use [`examples/eval/scripts/judge-kcu116-press.ts`](../examples/eval/scripts/judge-kcu116-press.ts) as the model: it reads the saved `run.json`, requires an intact published revision with passing gate evidence, then simulates the published files against its own stimulus.
    ```powershell
    node --import tsx examples/eval/scripts/judge-kcu116-press.ts 'runs/workflow-runs/<run-id>/run.json' runs/<judge-output>
    ```

Bench output the error hints can use: report each mismatch on its own line as `time <t> ns: <signal> expected <v>, got <v>` using `$error`, keep running for a few cycles (stop after about eight mismatches), and end with `$fatal` if the error count is above zero. From the sequence of mismatches the runner tells the model when the output is late or early by N clocks, stuck at one value, or x/z after reset. A bench that stops at the first mismatch gives only one line, so the pattern stays hidden. These error-library hints are on by default for factory runs; turn them off with `--no-error-hints` (or `--error-hints` to turn them on for a non-factory workflow).

Rules:
- Keep board-specific facts, prompts and repair hints in the project folder, never in shared code.
- Before trusting a failing run, run a positive control (a known-good solution through the same checks and tool paths). A failure may be the fixture or the toolchain, not the model.

Background: [HYBRID-FPGA-FACTORY-PLAN.md](HYBRID-FPGA-FACTORY-PLAN.md) sections 39.13 (cross-board acceptance and diagnostic routing) and 39.14 (the KCU116 acceptance run).

## Run the factory on the private RFSoC project

This applies the section above to the private target RFSoC design. The example task adds a register; replace it with your own change.

Before you start:
- Use a local model or a server you control. Do not send this design to cloud models or AMD's cloud search.
- Synthesis and timing need a valid Vivado Synthesis license (an expired one stops at `synth_design` with `Common 17-345`). XSim and block-design validation work without it.
- The factory never programs hardware. Board tests stay manual, on a published revision.

1. **Copy the project.** Work on a copy, for example `designs/asg_scope_factory/`, not your working folder. The factory edits its own candidate under `runs/factory/<id>/candidate`; copy a published revision back yourself.
2. **Write the task** in `TASK.md`. Example:
   ```markdown
   # Add a capture-count register to the scope

   Add a 32-bit read-only register CAPTURE_COUNT to the scope's AXI-Lite block at the next
   free offset. It counts completed captures, clears on reset, and wraps at 2^32.

   Keep unchanged: every existing register offset and reset value, the top-level ports,
   the block design, the clocks and the constraints.
   Board facts (do not change): part and clocks as set in the block-design script.
   Done when: tb_scope reads CAPTURE_COUNT = 3 after three captures, every existing
   register still reads its reset value, validate_bd passes, and out-of-context timing
   meets the scope clock.
   ```
   Add a matching check to the scope bench (three captures, then read the new offset and the old ones). Run it on the original design first: it must fail, and every other check must pass.
3. **Wrap the checks for the factory.** Factory checks must be `node checks/<driver>.mjs` with plain arguments. Save `checks/run.mjs`, which calls the existing driver from [the RFSoC example](../examples/rfsoc/README.md#asg-and-oscilloscope-example):
   ```js
   import { spawnSync } from "node:child_process";
   const result = spawnSync("python", ["scripts/asg_check.py", ...process.argv.slice(2)], { stdio: "inherit" });
   process.exit(result.status ?? 1);
   ```
4. **`project.json`:** keep `part`, `top`, `rtl`, `testbenches`, `constraints` and `bd_script`, and set:
   ```json
   "commands": {
   	"xsim_scope": "node checks/run.mjs tb_scope",
   	"xsim_asg": "node checks/run.mjs tb_asg",
   	"validate_bd": "node checks/run.mjs validate_bd",
   	"ooc_timing": { "run": "node checks/run.mjs ooc_timing", "exitCodeOnly": true, "seconds": 1800 }
   },
   "factory": { "wallSeconds": 7200, "maxAttempts": 5 },
   "facts": [{ "id": "part", "source": "<your block-design .tcl>", "pattern": "-part\\s+(\\S+)" }]
   ```
5. **`workflow.json`:** start from [`examples/factory/kcu116-press-counter/workflow.json`](../examples/factory/kcu116-press-counter/workflow.json).
   - `"factory": { "version": 1, "goal": "factory/goal.json", "mode": "checkpointed" }`, so missing facts and stuck runs ask you. Switch to `"yolo"` once runs are stable.
   - `protect`: `TASK.md`, `project.json`, `workflow.json`, `factory`, `checks`, the testbenches, the constraints and the block-design script.
   - One agent step that owns the scope RTL, for example `"outputs": [{ "name": "scope", "kind": "hdl_source", "path": "rtl/scope.sv", "required": true }]`.
   - Command steps in order `xsim_scope`, `xsim_asg`, `validate_bd`, `ooc_timing`, each with `"onFail": { "goTo": "<agent step id>", "maxRounds": 4, "routeByOutput": true }`.
   - Size `maxSeconds` and `timeoutSec` from a timed run of the original design; RFSoC timing runs take far longer than the KCU116 example.
6. **`factory/goal.json`:**
   ```json
   { "goalChecks": ["xsim_scope", "xsim_asg", "validate_bd", "ooc_timing"],
     "requirements": [
       { "id": "register", "text": "CAPTURE_COUNT reads the number of completed captures.", "checks": ["xsim_scope"] },
       { "id": "unchanged", "text": "Existing registers, the ASG and the block design are unchanged.", "checks": ["xsim_scope", "xsim_asg", "validate_bd"] },
       { "id": "timing", "text": "The scope meets timing out of context.", "checks": ["ooc_timing"] } ] }
   ```
7. **Positive control.** Apply a hand-written version of the change to another copy and run every command. All must pass; otherwise fix the project or tools before involving a model.
8. **Run it:**
   ```powershell
   $p = 'designs/asg_scope_factory'
   npm run workflow -- --workflow "$p/workflow.json" --folder $p --task-file "$p/TASK.md" --server local --model <model-name>
   ```
   Without `--no-pause` the run stops at pauses and questions for you.
9. **Judge it** with a separate script outside the project (modelled on [`judge-kcu116-press.ts`](../examples/eval/scripts/judge-kcu116-press.ts)) that reads the published revision and checks the new register with its own stimulus. Then copy the published files into your real project and test on the board.

## Run the tests and build the desktop app

### Run the tests

1. Run the full test suite from the repo root:
   - Linux/macOS: `npm test` (or `npx vitest run`)
   - Windows PowerShell: `npx.cmd vitest run`
2. Run TypeScript typechecking: `npm run typecheck`.

### Install on Linux (office servers, Linux desktop)

The AppImage cannot be built on Windows; build it on the Linux machine. The scripts are in `scripts/linux/`.

1. Get the code on the machine (`git pull`, or copy the repository without `node_modules`).
2. Check the machine and prepare it. This installs the npm packages and builds the web UI; it stops and prints the exact `apt`/`dnf` command if something is missing:
   ```bash
   bash scripts/linux/setup.sh --check   # only report
   bash scripts/linux/setup.sh           # check, then npm ci and web build
   ```
3. **Machine with a screen:** build and install the desktop app.
   ```bash
   bash scripts/linux/build-desktop.sh                      # AppImage and .deb into dist-desktop/
   bash scripts/linux/build-desktop.sh --with-evals         # or a test build with the Evals tab (see below)
   bash scripts/linux/install-desktop-entry.sh              # AppImage into the app menu (undo: --remove)
   sudo apt install ./dist-desktop/Agent Bench-*.deb       # or the .deb instead (Debian/Ubuntu)
   ```
   **Japanese edition (Work, Agents and Traces only):** build it next to the English one; it has its own name, profile and output folder, so both can be installed together.
   ```bash
   sudo apt install -y fonts-noto-cjk                          # Japanese fonts, once per machine
   bash scripts/linux/build-desktop.sh --japanese             # AppImage and .deb into dist-desktop-ja/
   sudo apt install ./dist-desktop-ja/Agent-Bench-Japanese-*.deb
   ```
   The installed Japanese app opens in Japanese; start it with `--english` for troubleshooting. Scope: [JAPANESE-UI.md](JAPANESE-UI.md).
   **Test build with the Evals tab:** `bash scripts/linux/build-desktop.sh --with-evals` makes `Agent Bench-evals-<version>` instead. The normal build, for sharing, leaves the eval add-on out, so its Evals tab has nothing behind it. The test build adds the add-on as one plain-JS bundle (`examples/eval/plugin.bundle.mjs`, from `desktop/build-server.mjs --evals`), the app's `src/`, `tsx` and the runtime packages the eval scripts import, and the benchmark checkouts in `external/` (`verilog-eval` is required; `rtllm` and `cvdp` when present). Settings: [`desktop/electron-builder-evals.cjs`](../desktop/electron-builder-evals.cjs). The machine still needs Icarus for scoring, Python for CVDP, and `node` on `PATH` for **Model and hardware**.
4. **Headless server (no screen):** use the browser version. On the server run `npm run app -- --folder <project>`; on your PC keep `ssh -L 4600:127.0.0.1:4600 <user>@<server>` open and browse to http://localhost:4600. Details: [server.md](server.md). `ssh -X` also works for the desktop app but is slow.

Notes for the desktop app on Linux:
- **Sandbox:** an AppImage cannot carry Electron's setuid `chrome-sandbox` helper, and Ubuntu 24.04 blocks the fallback, so the AppImage stops with a sandbox error. The menu entry made by `install-desktop-entry.sh` starts it with `--no-sandbox`; when you start it by hand, add `--no-sandbox`. The `.deb` installs the helper with the right permissions and needs no flag.
- **FUSE:** if the AppImage will not start, install `libfuse2` or run it with `--appimage-extract-and-run`.
- **Your data:** settings, window state, agents and runs live in `~/.config/Agent Bench`.
- **Tools:** an app started from the menu does not read your shell profile. It adds Icarus from `/usr/local/bin`, `/opt/iverilog/bin` and `/snap/bin`, and the newest Vivado under `/tools/Xilinx` or `/opt/Xilinx` (sets `XILINX_VIVADO`), when they are not already on `PATH`. Anything else must be on the `PATH` your desktop session has.
- **Terminal panel:** opens `$SHELL` (bash if unset) as a login shell.
- Never commit `dist-desktop/` or `dist-desktop-ja/`.

### Check the Linux desktop app from Windows (WSL)

Use this to see the Linux app on a Windows PC without a Linux machine. It needs Windows 11 (or Windows 10 with WSLg) and Ubuntu 22.04 in WSL.

1. Install Ubuntu once (PowerShell): `wsl --install -d Ubuntu-22.04`. Open it with `wsl -d Ubuntu-22.04`.
2. Install the libraries the desktop app needs (inside WSL):
   ```bash
   sudo apt update
   sudo apt install -y build-essential libnss3 libasound2 libfuse2
   ```
3. Install Node 22.19 or newer **inside WSL**, not the Windows one (`setup.sh` ignores programs under `/mnt/c`). For example with nvm:
   ```bash
   curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
   source ~/.nvm/nvm.sh && nvm install 22
   node -v
   ```
   Or unpack a Linux tarball from https://nodejs.org/ into your WSL home and add its `bin` to `PATH`.
4. Copy the repo into the WSL home, not `/mnt/c`, so the Windows `node_modules` stays untouched:
   ```bash
   mkdir -p ~/Harness
   rsync -a --exclude node_modules --exclude .git --exclude dist-desktop /mnt/c/Users/<you>/Documents/Personal/Harness/ ~/Harness/
   cd ~/Harness
   ```
   Install `rsync` with `sudo apt install -y rsync` if it is missing. Repeat the `rsync` to pick up later edits.
5. Check and prepare (installs packages, builds the web UI):
   ```bash
   bash scripts/linux/setup.sh
   ```
6. Start the app, either:
   ```bash
   npm run desktop                                # dev launch; the window appears through WSLg
   bash scripts/linux/build-desktop.sh            # AppImage and .deb into dist-desktop/
   bash scripts/linux/build-desktop.sh --with-evals   # test build with the Evals tab (needs external/verilog-eval)
   ```
   `--with-evals` needs `external/verilog-eval/dataset_spec-to-rtl`, which the `rsync` above copies only if it exists in your Windows checkout.

If Electron stops with a sandbox error, see the sandbox note under [Install on Linux](#install-on-linux-office-servers-linux-desktop).
