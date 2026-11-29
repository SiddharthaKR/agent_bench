# Brief: item 7 — draft a workflow with AI

Read `briefs/common.md` and `docs/plan-big-models.md` item 7 (with its "Decided" line) first. All decisions are approved; follow them exactly. Work in this folder on the current branch. Do not run git commands. TDD. No new packages. You may edit `src/shared/*` for the types this needs. Never touch `workflows/workflow-1.json`, `workflows/tutorial-counter.json`, `config.local.json`, `autoresearch/`, `workflow-tutorial/`. Keep the UI uncluttered: no new screen.

## Build

1. **Server:** `POST /api/workflows/draft` with `{ goal, folder, server? }`. It builds one prompt: the workflow format (the shared `Workflow` type described in plain words, with step types, `onFail`, variables and `{task}`/`{name}` placeholders), the open project's named commands from `project.json`, the agents with their skills and tools, and one or two example workflows (pick the closest by step types; keep the prompt under about 8k tokens). The model replies with the workflow JSON only.
2. **Server choice (decided):** the big model by default: a `draftServer` setting in config (a server name); if unset, use the session's server and show "Set a big model for drafts in config (draftServer)" once.
3. **Checks (decided):** parse the JSON (strip code fences); run `validateWorkflow`; every command step must use an existing project command or be marked as a new command. A command the model invents is returned as `newCommands: [{ name, command, description }]` and its steps point to it. On parse or validation errors, send the errors back to the model **once** to fix; if it still fails, return the errors and the raw reply.
4. **UI:** a "Draft with AI" button next to "+ New workflow" on the Workflows screen. It opens a small inline box: a goal text area and Draft. While drafting, a spinner and Stop. The draft then opens in the normal workflow editor marked "Draft — not saved", with any new commands listed at the top, each with Accept / Remove (decided: a draft may add new project commands when worth it; you accept each). Save writes the workflow (and accepted commands into `project.json`); Discard or leaving the screen drops it (decided: unsaved drafts are discarded, nothing written).
5. **Chat tool:** `propose_workflow(goal)` for agents that list it (add to `general` and `fpga`, off by default): calls the same draft path; the chat shows "Draft ready — open in Workflows", which opens it there as above. The agent never saves or runs it.
6. Docs: `docs/WORKFLOW-GUIDE.md` (a short "Draft with AI" section), `docs/GUIDE.md` and `web/src/guide/steps.ts` together.

## Tests

Use a fake model that returns canned replies: a valid draft; a draft with a code fence; an invalid draft fixed on the second reply; an invalid draft that stays invalid; a draft with an invented command (→ `newCommands`). UI tests: Draft with AI → editor shows "Draft — not saved"; Accept/Remove new command; Discard writes nothing.

## Checks

`npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, `npx.cmd vitest run --testTimeout=90000 --hookTimeout=90000` with `C:/iverilog/bin` on PATH. If the local Ollama is up, draft one workflow live with `local-fast` and paste the result into the notes (it may be poor; that is expected for a small model).

Round notes: `docs/rounds/2026-11-29-workflow-drafts.md`.
