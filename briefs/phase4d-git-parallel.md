# Phase 4d: git option and "try on both" across two servers (all opt-in)

You work alone; nobody can answer questions. Read `briefs/common.md` (follow its "Test first (TDD)" section), `docs/plan-big-models.md` (Phase 4d), `src/session.ts`, `src/checkpoints.ts`, `src/walkthrough.ts`, `src/server/http.ts` (the session routes), `src/shared/api.ts`, `web/src/work/WorkScreen.tsx`, `web/src/work/Feed.tsx` and `web/src/work/sessions.ts`. When a choice is not settled here, take the smaller option and list it under "Choices I made" in `docs/rounds/2026-11-28-phase4d.md` (write it as you go). Do not commit. Do not touch `config.local.json` or `workflows/workflow-1.json`.

**Rules:**
- **No new dependencies.** Call the `git` command-line tool with `execFile`, never through a shell, with `GIT_TERMINAL_PROMPT=0`.
- **Another builder is adding `src/wave/`, `src/regmap/`, `src/tbgen.ts` and the tool presets at the same time.** Do not edit those, `src/project.ts` or `web/src/work/BottomPanel.tsx`.
- **Everything here is off by default.** A normal session must behave exactly as today. Prove that with the existing session tests passing unchanged.

## 1. Git helpers: `src/git.ts`

- `isRepo(folder)`
- `currentBranch`
- `changedFiles` (porcelain status: path and kind)
- `fileDiff(folder, path)` (unified diff against HEAD, with untracked files shown as all-new)
- `createBranch(name)` and `commitAll(message)`
- `addWorktree(folder, branch, dir)` and `removeWorktree`
- Branch names are checked: `agent/<slug>`, `[a-z0-9._/-]`, never starting with `-`.
- Every call has a 30 s timeout and returns a clear error when git is missing or the folder is not a repo.
- Tests use a temporary repo made with real `git init` (skip with a message if git is missing): status kinds, diff text, untracked files, a bad branch name is refused, worktree add and remove.

## 2. Changes view (git repos only)

- In a git repo, a **Changes** section in the file-tree column lists the changed files (M/A/D/?), each with +/− counts.
  - Clicking a file opens a read-only diff tab, with added and removed lines coloured from the theme tokens.
  - Folders that are not repos show nothing.
- Routes:
  - `GET /api/git/status?folder` returns `{repo: false}` when not a repo
  - `GET /api/git/diff?folder&path`, with the same folder and path checks as the file routes
- Tests: the routes (repo and not a repo, path outside the project refused) and the diff-line classifier used by the UI.

## 3. Session branch (opt-in per session)

- New-session option **"Work on a branch"**, shown only in a git repo and off by default.
  - When on, the session first creates and switches to `agent/<short-session-id>`. It refuses if the working tree has uncommitted changes, with a clear message: commit or stash first.
  - After each turn that changed files, it commits all changes, with the walkthrough's first line as the subject and its check results in the body.
- Checkpoints keep working as today.
- The app never merges, pushes or deletes the branch. The user does that. The walkthrough shows the branch name.
- Tests:
  - off by default (no git calls at all)
  - on: the branch is created, one commit per changing turn, no commit for a turn that changed nothing
  - a dirty tree is refused

## 4. "Try on both" (opt-in per task)

- In the chat box, a **Try on both** button appears only when at least 2 model servers are configured.
- It asks which two servers (defaults: the current one plus the next one), then runs the same message as two separate sessions at the same time:
  - Each session works in its own copy:
    - **in a git repo:** a worktree on `agent/try-<id>-a` and `-b`, under `runs/try/<id>/a|b`
    - **otherwise:** a copy of the project's source files under `runs/try/<id>/a|b`, skipping `.git`, `node_modules`, `runs`, `dist`, `.Xil`, `*.runs`, `*.cache`, `*.sim` and files over 5 MB, with a total cap of 200 MB (refused above it)
  - Both use the same agent and the project's agent tools.
- A **side-by-side view** shows each attempt's feed, its walkthrough checks (pass/fail), time, tokens/s and its changed files with diffs. Two buttons: **Keep A** and **Keep B**.
  - Keeping one copies its changed files back into the real project (a checkpoint is made first, so it can be undone) and removes both copies.
  - **Discard both** removes both.
- **Guard:** the two servers must be different. Two attempts on the same server are refused with "Pick two different servers; one server runs one agent at a time".
- Tests, with fake model servers:
  - both sessions really overlap in time
  - copies skip the listed folders, and the 200 MB cap is enforced
  - Keep copies back only that attempt's changes and makes a checkpoint
  - Discard removes the copies
  - the same server twice is refused
  - the button rule (hidden below 2 servers)

## 5. Parallel workflow steps

- A workflow step may set `"parallel": "<group>"`. Consecutive steps with the same group run at the same time; the next step waits for all of them.
- Steps in one group must use **different servers**: an agent step's `server`, or the run's server. Command steps have no server and may always run in parallel. `validateWorkflow` reports a group that puts two agent steps on one server.
- An onFail inside a group jumps after the whole group finishes.
- Tests: overlap in time (fake runAgent with delays), the next step waits, the same-server group is refused, and a workflow without groups runs exactly as before.

## Checks

- `npm.cmd install` first (this is a fresh worktree).
- `npx.cmd tsc --noEmit` (root and `web/`).
- `npx.cmd vitest run` with `C:/iverilog/bin` on PATH. The process-tree kill test can flake under load; say if anything else fails.
- `npm.cmd run web:build`.
- Report the counts, each new test, and that you saw it fail first.
- Confirm the existing session, workflow and checkpoint tests pass unchanged.
