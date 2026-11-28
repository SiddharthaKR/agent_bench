# Brief: ZCU208 ASG/scope example workflow, and how to restore a deleted example

Read `AGENTS.md` and `briefs/common.md` first, and follow them. Work on the current branch (`big-models`) in this folder.

## Goal

The owner works daily on the ZCU208 (RFSoC) ASG/oscilloscope design. Add it as one more **example** next to the existing `examples/zcu208` and `examples/pyrpl` samples. Like those samples, it is deletable. Then document, **only in README files**, how to restore an example or workflow after deleting it. No restore button or other UI change.

## Sources to read (outside this repo, read-only; never edit them)

- `C:/Users/siddh/Documents/Personal/Study/ZCU208/designs/asg_scope_pyrpl/` — README.md, SPEC.md, project.json, rtl/, sim/, rf_pyrpl.tcl, constraints/. Skip `.work/`.
- `C:/Users/siddh/Documents/Personal/Study/ZCU208/engineering-knowledge/packs/zcu208.json` — ZCU208 topics (SDT Device ID, bare-metal ELF build, RFDC clocking).
- `C:/Users/siddh/Documents/Personal/Study/ZCU208/engineering-knowledge/tools/rfdc_explore/` — RFDC clocking rules.
- `C:/Users/siddh/Documents/Personal/Study/ZCU208/engineering-knowledge/checks/bd_validate.tcl`, `checks/rtl_sim.py`, `checks/project_vitis.py`, `checks/vitis_elf.py` — how the checks were run.
- `C:/Users/siddh/Documents/Personal/Study/ZCU208/engineering-knowledge/experience/ip-pin-names-from-catalog.md` — lesson: give real IP pin names, never guess (BD 5-235, 41-701).

Never read or copy anything from `engineering-knowledge-private/` or `projects/asg_scope_rf_bench/` (held-out grader).

## What to add, in `examples/zcu208/`

1. **A skill** `zcu208-asg-scope.md`, in the same format as `zcu208-base-design.md`. It covers the asg/scope register map and buffer addresses from SPEC.md and README.md, the trigger routing, the BRAM one-cycle read rule, RFDC clocking rules (from rfdc_explore), SDT Device ID and ELF build notes (from the pack), and the pin-name lesson: look up pins with `get_bd_pins`/`get_bd_intf_pins` and `report_property` before connecting, never guess. Keep it short: the existing skills' length is the guide.
2. **A workflow** `zcu208-asg-scope.json`, in the same format as `zcu208-update.json`. Steps: agent edit (skills: the new skill plus `vivado-batch`) → xsim of `tb_asg` and `tb_scope` (pass when the logs show `ENGKB_ASG_PASS` / `ENGKB_SCOPE_PASS`) → `validate_bd_design` → out-of-context synthesis of `top` at 250 MHz with a timing check (WNS ≥ 0). On a failed check, go back to edit, at most 2 rounds. The commands come from `project.json` names, the way `zcu208-update.json` does it.
3. **A project.json command sample** in `examples/zcu208/README.md`: the `commands` entries the workflow needs (xsim run, validate_bd, ooc synth plus timing), for the owner to paste into his project's `project.json`. Use Vivado/xsim only; the office servers have no Yosys.
4. Do **not** copy the RTL, testbenches or BD Tcl into this repo. The README tells the user to point the workflow at their own project folder (for example `Study/ZCU208/designs/asg_scope_pyrpl`).

## Restore info (README only)

- Find out from the code how examples become workflows and skills, and what the delete buttons in the Workflows and Skills screens remove. Read the code; don't guess.
- In `examples/README.md` and the top-level `README.md` (a short line pointing to it), add a "Restore a deleted example or workflow" section with the exact commands, for example `git checkout -- examples/zcu208` for a deleted example file, and how to add a sample workflow back to the Workflows list.
- Update `docs/GUIDE.md` and `web/src/guide/steps.ts` together **only if** they list the examples.

## Rules

- TDD where there is code. If existing tests load every example workflow (search `test/` for `examples/`), make sure the new JSON passes them. Add a test that the new workflow loads, if none would cover it.
- Never touch `workflows/workflow-1.json`, `config.local.json`, `.github/`, or anything outside this repo.
- No new packages.
- One commit per change, with a body of Why / What / Checked. No Co-Authored-By lines.
- Checks before finishing: `npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, and `npx.cmd vitest run --testTimeout=60000 --hookTimeout=60000` with `C:/iverilog/bin` on PATH.
- Write round notes to `docs/rounds/2026-11-29-zcu208-asg.md`: what was built, "Decisions to confirm", and checks.
