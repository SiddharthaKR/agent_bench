# Full code check (read and test only)

You work alone. Check the whole Agent Bench repo (branch big-models) and report whether everything is fine.

**Do not change, commit or delete any file** except the report `docs/rounds/2026-11-28-codex-check.md`.

1. Run: `npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, and `timeout 900 npx.cmd vitest run --testTimeout=60000 --hookTimeout=60000` (with C:/iverilog/bin on PATH). Record the results. One quality test is known to fail only because of the laptop's config.local.json; confirm that is the only failure.
2. Read src/, web/src/, desktop/, scripts/, workflows/, examples/. Look for real bugs: wrong logic, unhandled errors, path escapes outside the project folder, unsafe shell quoting, leaks of secrets (API keys) to the web UI, race conditions in run-store/pty, dead code, docs that name files or commands that don't exist.
3. For each finding give: file:line, what goes wrong, a concrete input that triggers it, and a suggested fix. Mark each as bug / risk / nit. Say clearly which ones you verified by running something.
4. End with a one-line verdict.
