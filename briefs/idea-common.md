# Rules for every idea builder

- You work alone in your own git worktree and branch; nobody can answer questions. Each idea is described in `docs/rounds/2026-11-28-ideas-brainstorm.md` (problem + change); build exactly that, the smallest version that fully works. If a detail is open, pick the simplest choice and write it down in your notes under "Decisions to confirm".
- Only touch the files your ideas need; another builder owns the other ideas (listed in your brief).
- **TDD:** test first (see it fail), then code, then tidy. Never install or download packages. No git push. Do not touch `config.local.json`, `runs/`, `workflows/workflow-1.json`. Never read held-out traces.
- Keep the core general: FPGA flows are not RFSoC board-only; RFSoC board/PyRPL specifics belong in `examples/`.
- Code easy for newcomers. UI text in plain short words.
- **One commit per idea**: title `feat(area): ...`, body Why / What / Checked. No Co-Authored-By or "Generated with" lines.
- Before finishing: `npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, `timeout 900 npx.cmd vitest run --testTimeout=60000 --hookTimeout=60000` (C:/iverilog/bin on PATH). Update `docs/GUIDE.md`/`docs/HOWTO.md` if a user-visible feature or a how-to changes (and `web/src/guide/steps.ts` only if a tour step becomes wrong).
- Notes in `docs/rounds/2026-11-29-idea-<letter>.md`: per idea what you built, tests, decisions to confirm, what is unverified (for example needs Vivado). Commit notes last.
