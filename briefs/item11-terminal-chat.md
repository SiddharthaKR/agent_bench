# Brief: item 11 — terminal chat with `bench`

Read `briefs/common.md` and item 11 (including its decision) in `docs/plan-big-models.md`. Build after items 8–10 in roadmap order. No new dependencies. This is an interactive agent chat program that runs from a terminal tab in Agent Bench or over SSH; it is not a shell command shortcut that merely opens the browser.

## Acceptance criteria

1. The user types `bench` and gets an interactive terminal chat. Inside the app, it uses the running Agent Bench server and project; over SSH, it can run against the local checkout/server and the selected project without requiring Electron or a browser.
2. First screen/header shows agent, server, model, folder, and enabled Harness switches. The header refreshes after `/agent`, `/server`, or project/session changes.
3. Each tool call renders as one concise line with elapsed time; compile results and long logs show a digest, not a dump. Agent answer, tool steps, questions, failures and stop state remain readable in a normal terminal. Use ANSI styling only when stdout is a TTY; plain text must work in redirected output.
4. When “Ask me before edits” is enabled, edits show `[y]es / [n]o / [d]iff`. The implementation must reuse the existing proposal/approval semantics; it must never treat a terminal keystroke or pasted answer as approval for a different proposal.
5. Slash commands: `/new`, `/agent`, `/server`, `/plan`, `/act`, `/compact`, `/stop` and Esc, `/sessions`, `/continue`, `/exit`. Invalid commands and selections explain the valid choices without ending the process. Ctrl+C/Esc stops the current model turn cleanly; `/exit` leaves the saved session available.
6. A terminal-created session is stored using the existing session store/snapshot format and appears in the app's session list after `/exit`; `/continue` can resume it. Conversely, a session created in the app can be continued in `bench`. The terminal view is not mirrored live into the app's chat panel; the owner can continue from the saved session there afterward.
7. No model/provider request happens merely by starting `bench`, listing sessions, changing agent/server, or entering plan/act mode. All commands use the configured server and folder scope.
8. Provide the literal `bench` invocation from the repo and installed app. For the app's integrated terminal, install a small shim in the PTY environment or use an equivalent reliable command discovery path. For SSH use a documented executable/bin install or direct Node entry. Do not silently mutate the machine-wide PATH.

## Existing integration points

- `src/pty.ts` and `web/src/work/TerminalTabs.tsx` provide the app's interactive PTY tabs. A CLI child process inherits the PTY environment and can use terminal input/output directly.
- `src/session.ts` provides `createSession`, `SessionEvent` streams, mode switching, compaction, stop and resumable snapshots. It already emits tool/step/status/usage events that can be rendered as concise terminal output.
- `src/server/http.ts` persists session metadata and `state.json`, exposes session creation/events/message/stop/answer/mode/compact and saved-session restoration. `web/src/work/sessions.ts` and `SessionPicker.tsx` show the app's existing saved-session flow.
- `src/cli-question.ts` is a small readline-based pattern for terminal questions; `src/cli.ts` and `src/cli-workflow.ts` show existing command parsing patterns. Avoid building a second agent engine.
- `src/walkthrough.ts` and trace/feed events contain tool-call/check summaries and timing data suitable for concise output.

## File ownership proposal

- `src/bench.ts` or `src/cli-bench.ts` — entry point, terminal lifecycle, key handling, command loop and graceful exit.
- `src/bench/commands.ts` — parse/validate slash commands and state transitions as pure functions.
- `src/bench/render.ts` — header, tool line, digest, diff and proposal prompts; TTY detection and plain-text fallback.
- `src/bench/transport.ts` — session operations over the running app HTTP API; standalone path uses the existing engine/session store rather than reimplementing model/tool logic.
- `src/server/http.ts`, `src/shared/api.ts`, `src/shared/engine.ts` only if a narrow session-list/open/continue endpoint is missing; preserve current saved-session semantics.
- `desktop/main.mjs` / `src/pty.ts` — only if integrated PTY needs to expose the packaged `bench` executable through a per-process PATH shim. Do not change the system/user PATH.
- `package.json`, `bin/bench.mjs` or platform shim — provide the literal command for repo/install/SSH use with no new package. Keep launch path documented and test it from a working directory containing spaces.
- `test/bench-commands.test.ts`, `test/bench-render.test.ts`, `test/bench-session.test.ts`, plus a narrow PTY/HTTP integration test. Keep terminal rendering logic separate from process I/O so it is testable.

## Test strategy

- Unit tests cover every slash command, aliases/case rules, invalid args, prompt selection, key handling, TTY versus plain output, event-to-line rendering, tool timings, log digest and proposal y/n/diff resolution.
- Use a fake session/model for a complete terminal conversation; assert that model events and tool output render once and `/stop` aborts the active turn.
- Use the real local HTTP app server with a temporary runs/session directory and a fake model to create a terminal session, exit, list it from the app session API, reopen/continue it, and verify the saved transcript and mode. Repeat in reverse: start through the app API, continue via `bench`. This is local integration only; no real model server required.
- Test the command launcher/shim from a path with spaces, ensure it uses the app server in integrated mode, and ensure standalone SSH mode has no Electron dependency. Do not launch shells or modify global PATH in unit tests.
- Run type checks, web build, and full suite; manually smoke `bench` in the desktop PTY and an SSH shell if accessible. Report SSH verification separately if the office host is unavailable.

## Open implementation choice to resolve in the brief's spirit

The app already saves resumable sessions through its HTTP server, while a remote SSH terminal may have no running browser server. Prefer one session-store implementation shared by the HTTP route and standalone CLI so both paths write the same session metadata/snapshot format. Avoid a second persistence format or a second agent loop. The app terminal should attach to the running server; standalone mode can start the same engine locally and persist to the selected Agent Bench data directory.
