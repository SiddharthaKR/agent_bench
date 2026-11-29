# Brief: item 10 — private cloud helper and cloud-in-charge mode

Read `briefs/common.md`, item 10 and its decisions in `docs/plan-big-models.md`, and the existing `briefs/item10a-cloud-helper.md`. Implement item 10 in two ordered slices: **10a Mode A**, then **10b Mode B and the Copilot MCP server**. The separate `../Harness-cloud` worktree is read-only reference until this checkout is ordered to take the feature. Do not copy it wholesale: review and selectively integrate its provider, redaction, config, approval, and test logic against this branch's current contracts. No new dependencies; the MCP SDK is already used by `src/mcp.ts`.

## Shared decisions and acceptance criteria

- Office cloud choices are GitHub Copilot and Gemini API; there is no Claude or Codex provider. Copilot is invoked through its CLI in non-interactive mode. GitHub Models is only a fallback when the Copilot CLI is not allowed.
- Never fabricate credentials or claim live provider verification without them. All automated tests use injected fake HTTP clients and CLI runners. Record whether Copilot CLI is installed and its supported prompt/no-tools flags on the implementation machine; verify actual auth only when credentials are available.
- Keep provider secrets in environment variables. Do not write them into project files, traces, cloud logs, errors, or UI responses.
- Keep provider work behind narrow modules with injectable dependencies. Add no external network calls to tests.

## 10a — local main, private cloud helper

1. Add `CloudConfig` in `src/shared/cloud.ts` / `src/shared/api.ts` and merge shared and local settings through `src/config.ts`. Providers: `copilot-cli`, `gemini`, `github-models`; configurable CLI command/args; Gemini model and key env name (default `GEMINI_API_KEY`); GitHub Models model and token env name. Keep local credentials in env; never commit `config.local.json` changes.
2. Copilot CLI runs in a newly created empty temporary directory, with only the redacted question, a configured non-interactive prompt argument, no available tools/custom instructions/built-in MCPs where supported, and a hard time limit. Remove the temp directory in `finally`. Discover actual CLI flags with local `copilot --help` when installed; otherwise document configurable expected flags without claiming live verification.
3. Gemini uses `generateContent`; GitHub Models uses its OpenAI-compatible chat endpoint. Both use a timeout, redirect protection, generic sanitized errors, and env-sourced credentials.
4. `ask_cloud(question, context?)` is available only when the global “Cloud helper” switch is on and the agent lists the tool. Add it to `fpga`, `general`, and `dpu`, off by default. Policy in project `project.json`: `cloudPolicy: never | ask | auto`, default `ask`. `never` refuses; `ask` shows the exact redacted outgoing text with Send / Edit / Cancel; `auto` skips preview but still redacts and logs. Map placeholders back in the reply.
5. Redaction defaults on for module/signal/port names, `0x…` register and memory addresses, IPs and host names (including configured hosts), file paths/folder names, FPGA part numbers, and user-supplied confidential words. Every kind can be toggled; entries can be edited, added, and deleted; `keep` entries are never replaced. Persist in `config.local.json` under `cloud.redaction` and expose a compact gear editor. Use stable per-message placeholders (`MOD_n`, `SIG_n`, `ADDR_n`, `HOST_n`, `PATH_n`, `PART_n`, `WORD_n`).
6. Append every outbound redacted message to `<project>/.agentbench/cloud-log.jsonl`: redacted text, provider, timestamp, reply length. Do not record secrets or the unredacted question.
7. Document setup, provider configuration, redaction, policies, privacy limits, and how to check CLI availability in `docs/HOWTO.md`, `docs/GUIDE.md`, and `web/src/guide/steps.ts`.

## 10b — cloud main, local builder, and Copilot MCP server

1. Offer Mode B in the same compact Harness settings, off by default. Copilot agent mode can call Agent Bench using either a terminal command (`npm run agent … --answer-only`) or a stdio MCP server. State clearly that Copilot can read its open files, so Mode B with Copilot is not private. The Agent Bench MCP server also supports calling the local model as a helper.
2. Provide an Agent Bench MCP **server** alongside the existing MCP client (`src/mcp.ts`). Reuse the installed MCP SDK and existing engine/API contracts. Expose a small allowlisted set of local builder actions: start/continue a session, inspect current session/run state and ask for an answer. Do not expose unrestricted arbitrary file or shell access beyond the tools already granted to the selected local agent. Keep output compact and errors sanitized.
3. From inside Agent Bench, support a cloud planning step (Gemini API or Copilot CLI) followed by local-model work steps in a workflow/session. Preserve the plan and handoff in the trace; only the local builder edits project files and runs local tools. Local tools and project context stay local unless a user explicitly chooses a provider request under the Mode A rules. Provider settings are per project; no implicit switch to cloud.
4. Treat process startup/shutdown, protocol framing, session identity, aborts, authorization, and folder scope as first-class behavior. MCP tools must be usable by Copilot CLI/agent mode without a browser session and must not disclose API keys.
5. Document both entry paths, privacy limits, setup and allowed tool scope in `docs/HOWTO.md` and the guide/tour.

## Suggested file ownership and integration map

**10a:** `src/shared/cloud.ts` (provider and redaction types/defaults); `src/config.ts` (merge/read/write `config.local.json`); `src/cloud/providers.ts`, `redact.ts`, `tool.ts`; `src/agent.ts`, `src/session.ts`, `src/engine.ts`, `src/agent-store.ts` (conditional tool wiring and preview callback); `src/shared/api.ts`, `src/types.ts` (question kind / public types); `src/server/http.ts` (safe settings routes); `web/src/QuestionCard.tsx`, `web/src/settings.tsx` plus a small `web/src/cloud-settings.tsx`; `agents/{fpga,general,dpu}/agent.json`; `src/cli-question.ts`; docs and tests.

**10b:** new `src/cloud/mcp-server.ts` or `src/mcp-server.ts` (stdio MCP server); `src/cli.ts` or a dedicated CLI entry for `--answer-only`; narrow engine methods/types in `src/shared/engine.ts`; `src/engine.ts` for provider-planned/local-executed workflow steps; `package.json` scripts/bin only if needed to make the approved CLI invocation real; integration tests with a local fake MCP client/server and fake provider.

The sibling `../Harness-cloud` contains a substantial Mode A reference: `src/cloud/{providers,redact,tool}.ts`, `src/shared/cloud.ts`, config merge/storage, ask-preview UI, per-project policy, cloud log, and fake-provider tests. Its provider code already captures the empty-temp-folder Copilot pattern and sanitized key handling. Port behavior in small reviewed slices; retain this checkout's current API types, protected-file rules, test conventions, and any fixes made since the sibling branch diverged. Do not import its unfinished assumptions or merge unrelated diffs.

## Test strategy

- **10a unit tests:** injected Copilot runner proves empty temp cwd, exact prompt/no-tools args, timeout and cleanup; fake Gemini/GitHub HTTP clients verify request shape and secret-free failures. Redaction tests cover every kind, add/edit/delete, keep list, stable placeholders and mapping back. Tool tests cover `never` / `ask` / `auto`, exact preview, edited prompt, cancellation, redacted log, reply mapping and no writes on cancel. Agent tests prove tool absent when disabled/unlisted. Config tests prove local settings override shared settings without exposing env secrets.
- **10b local integration tests:** launch the MCP server against a fake client and fake engine; verify initialize/list/call, bounded tool set, folder scope, cancellation, errors and shutdown. Exercise CLI answer-only against a fake local model/provider. Test cloud-plan → local-builder handoff without external credentials and assert files/tools are touched only by the local builder.
- Run the project's standard type checks, web build, and full test suite after each slice; browser-check the preview editor, gear controls and MCP connection path. Any real provider check is a separate manual check requiring existing auth; do not use credentials in automated tests.

## External verification limits

Copilot CLI installation/flags/auth, Gemini API key/auth and actual office connectivity require the owner's machine/account. No code or test should create credentials. A live request is optional evidence, never a prerequisite for the fake-client test suite; explicitly report unavailable provider checks.
