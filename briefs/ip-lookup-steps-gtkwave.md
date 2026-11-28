# Brief: IP pin lookup, disabling workflow steps, Open in GTKWave

Read `AGENTS.md` (if present) and `briefs/common.md` first, and follow them. Work in this folder on the current branch. Do not run git commands; Claude commits after review. Design decisions below were approved by the owner; do not change them. If something is still unclear, write it under "Decisions to confirm" in the round notes and take the smallest choice.

TDD: write each test first, see it fail, then code. No new packages. Never touch `workflows/workflow-1.json`, `workflows/tutorial-counter.json`, `config.local.json`, `autoresearch/`, `workflow-tutorial/`.

## Part 1: Vivado IP lookup and IP pins

Port the approach of `C:/Users/siddh/Documents/Personal/Study/ZCU208/engineering-knowledge/engkb/catalog.py` (read it; read-only) to TypeScript in `src/tools/ip/`. It reads `component.xml` (IP-XACT) under `<vivado root>/Vivado/data/ip/xilinx/<name>_v*/` (the install root may also hold Vivado directly; handle both layouts). It never starts Vivado.

1. **Finding Vivado** (approved: config + auto): a `vivado.root` setting in `config.json` / `config.local.json`. If unset, try in order: `XILINX_VIVADO` env, the `vivado` executable on PATH (its install root), then the newest of `C:/AMDDesignTools/<ver>`, `C:/Xilinx/<ver>`, `/tools/Xilinx/<ver>`, `/opt/Xilinx/<ver>`. When nothing is found, the tools return one plain line saying so and how to set `vivado.root`. Cache the found root and the parsed IP list for the process.
2. **Tools for the fpga agent:**
   - `ip_search(query)`: installed IP matching a name or words in the display name/description; up to 15 lines of `name  vlnv  display name`.
   - `ip_pins(name, version?)`: bus interfaces (name, type, mode, associated bus, "only if <condition>") and other pins (name, direction, condition), as in `ip_reference` there. Note when ports are generated at configuration time (`_decl` interfaces). Cap the output (about 40 lines, with a "more" line).
   - `ip_params(name, filter?)`: parameters with defaults, paged (as `inspect_ip`).
3. **Pins up front** (approved): when the fpga agent starts a task, find the IP named in the task text and in the project's block-design Tcl (the files the project uses; look at how `examples/zcu208/zcu208-update.json` and the starters name it, else `*.tcl` containing `create_bd_cell`). Add a compact "IP reference" block to the first message, trimmed as in `ip_reference`: IP already in the design lists only the interfaces/pins the task names. Cap about 9000 chars. Nothing is added when no IP is found or Vivado is not found.
4. **Switches** (approved: can switch off, on by default):
   - per agent: an "IP pins up front" on/off on the Agents screen, saved in the agent's `agent.json` (default on for `fpga`, off for others); the three tools follow the agent's normal tool on/off list.
   - per workflow agent step: an optional `ipPins: false` that turns the up-front block off for that step.
5. Tests with a small fake install tree of `component.xml` files in `test/fixtures/` (write them by hand, modelled on real IP-XACT: `axi_dma`, `axi_gpio`, `blk_mem_gen`).

## Part 2: Disable a workflow step (approved)

- A checkbox on each step in the Workflows screen, saved in the workflow JSON as `"enabled": false` (missing means enabled).
- A disabled step is shown as `Skipped (disabled)`; the run goes on to the next step.
- An `onFail.goTo` (or any jump) that targets a disabled step goes to the next enabled step after it. If none is left, the run ends as it would after the last step.
- `validateWorkflow` still accepts a workflow whose steps are all disabled (it simply finishes) but reports a jump to an unknown id as before.
- Works for every workflow, including bundled ones and `run_workflow`.

## Part 3: Open in GTKWave (approved)

- An "Open in GTKWave" button in the wave view header (`web/src/work/WaveView.tsx`), shown only when GTKWave is found: `gtkwave` setting in config, else `gtkwave` on PATH, else `C:/iverilog/gtkwave/bin/gtkwave.exe`. The server starts it detached with the VCD path; the path must be inside the open folder.
- A global switch to hide it: in the gear settings (`web/src/settings.tsx`), "GTKWave button", default on. No MCP; the agent's text wave tools are unchanged.

## Docs

Update `docs/GUIDE.md` and `web/src/guide/steps.ts` together, `docs/HOWTO.md` (set `vivado.root`), and `README.md` tool list if it lists tools.

## Checks before finishing

`npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, and `npx.cmd vitest run --testTimeout=60000 --hookTimeout=60000` with `C:/iverilog/bin` on PATH. Also run `ip_pins axi_dma` against the real install on this PC if one is found, and paste the first lines into the notes.

Round notes: `docs/rounds/2026-11-29-ip-steps-gtkwave.md` (what was built, decisions to confirm, checks, what was not checked).
