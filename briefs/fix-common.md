# Rules for every fix builder

- You work alone in your own git worktree on your own branch; nobody can answer questions. Only touch the files your brief names (and new test files). If a fix truly needs another file, keep the change minimal and say why in your notes.
- The findings come from `docs/rounds/2026-11-28-codex-check.md`; read each one there for full detail.
- **TDD:** for each finding, first write a test that fails because of the bug (run it, see it fail), then fix the code, then tidy. Put tests under `test/` (or next to existing ones for `web/src` and `examples/eval/test`).
- Never install or download packages. Do not run git push. Do not touch `config.local.json`, `runs/`, `workflows/workflow-1.json`.
- Code must be easy for a newcomer: plain names, a short comment for anything not obvious.
- **One commit per finding** on your branch, message: a short title like `fix(area): ...`, then a body with Why / What / Checked. No Co-Authored-By or "Generated with" lines.
- Checks before you finish: `npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, and `timeout 900 npx.cmd vitest run --testTimeout=60000 --hookTimeout=60000` with `C:/iverilog/bin` on PATH. Report any test that fails and whether it failed before your change.
- Write notes to `docs/rounds/2026-11-28-fix-<letter>.md`: each finding, the test you added, what you changed, and anything you could not fix (with why). Commit the notes last.
