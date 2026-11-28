# Brief: move the harness switches into the gear settings

Read `briefs/common.md` first. Work in this folder on the current branch. Do not run git commands. TDD. No new packages. Never touch `workflows/workflow-1.json`, `workflows/tutorial-counter.json`, `config.local.json`.

Owner's decision (approved): keep the UI uncluttered. All harness switches live only in the gear settings (`web/src/settings.tsx`), in one group named "Harness", as global on/off:

- IP pins up front (default on)
- Compile after every edit (default on)
- Vivado log digest (default on)
- GTKWave button (default on)

Changes:

1. Remove the "IP pins up front" and "Compile after every edit" checkboxes from the Agents screen (`web/src/agents/AgentsScreen.tsx`) and the "Allow IP pins up front" / "Allow compile after edit" checkboxes from the workflow step editor (`web/src/workflows/StepCard.tsx`). Keep the "Step enabled" checkbox in the step editor.
2. The global settings must reach the server for sessions and workflow runs (look at how other gear settings reach the server today; reuse that path). A switch that is off turns the feature off everywhere.
3. Keep the code defaults as they are: IP pins and compile-after-edit apply to the `fpga` agent only. Keep reading `ipPins` / `compileAfterEdit` from `agent.json` and from workflow step JSON so hand-edited files still work, but the global switch off always wins.
4. Update tests, `docs/GUIDE.md` and `web/src/guide/steps.ts` together.

Checks: `npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, `npx.cmd vitest run --testTimeout=60000 --hookTimeout=60000` with `C:/iverilog/bin` on PATH.

Round notes: append a "Switches moved to settings" section to `docs/rounds/2026-11-29-digest-editcheck.md`.

## Also: move the added types into src/shared

Earlier builders extended `src/shared/*` types through `declare module` augmentations in `src/workflow-settings.ts` and `src/tools/ip/settings.ts` (ipPins, compileAfterEdit, enabled, vivadoLogDigest, gtkwaveButton). Move those fields into the real interfaces in `src/shared/` and delete the augmentations, so the types live in one place.
