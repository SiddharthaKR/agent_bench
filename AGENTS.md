# Working on Agent Bench

Agent Bench aims to turn a written specification and approved target into a complete, independently verified FPGA bitstream from a clean workspace. For repairs, preserve working behavior and make small, reviewable changes. Improve verified outcomes at a fixed budget while preserving user control. Distinguish starter completion, clean-start autonomy and physical hardware validation.

For harness development, read the **Execution queue** in [the active plan](docs/HARNESS-IMPROVEMENT-PLAN.md), then the relevant task and its checks. The queue owns implementation order and status. [HANDOFF.md](HANDOFF.md) and the factory, adapter and roadmap documents provide context. Follow the user's current scope. A review or planning request does not authorize implementation.

When asked to continue implementation, choose the first ready unfinished task in the requested track. For autonomous design work, use [A0–A7](docs/HARNESS-IMPROVEMENT-PLAN.md#autonomous-design-from-specification-to-bitstream). Check `git status --short` and existing work first. Preserve unrelated changes. Reproduce the failure, add a failing test, implement the smallest shared fix, rerun the test and relevant regressions, then inspect the diff. Use `npm run test:windows -- <test files>` on Windows or `npm test -- <test files>` elsewhere, plus `npm run typecheck` for TypeScript changes.

Keep checks independent of the solver. Do not expose hidden judges, weaken checks, tune frozen fixtures, broaden tool permissions to silence failures, or publish unverified work. Report skipped and unavailable checks explicitly. Keep credentials and private traces local.

Before handing off implementation, update the queue and evidence log in the active plan with the task ID, checks, measured result, remaining uncertainty and next action. Distinguish an implemented fix from a measured improvement. Prioritize shared reliability before factory expansion.

English and Japanese editions are supported together. Every subsequent fix, change and improvement must account for Japanese behavior as well as English. Keep shared behavior in one implementation, add Japanese translations for new interface text, preserve code/logs/filenames verbatim, check Japanese layout and cover both locales in relevant regressions. Japanese mode exposes only Work, Agents and Traces; preserve the full English edition. Record any unavailable Japanese check or explicit scope exception. See docs/JAPANESE-UI.md for the agreed edition scope.
