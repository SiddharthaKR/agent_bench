# Brief: item 10a — private cloud helper (Mode A) with Copilot CLI and Gemini

Read `briefs/common.md` and `docs/plan-big-models.md` item 10 (with its "Decided" lines) first. Decisions are approved; follow them exactly. This brief is **Mode A only**; Mode B and the MCP server are item 10b later. Work in this worktree on its branch. Do not run git commands. TDD. No new packages. You may edit `src/shared/*` for needed types. Never touch `config.local.json`. Tests never call a real cloud service or a real Copilot CLI: inject the runner and HTTP client.

## Build (in `src/cloud/`)

1. **Providers** in config: `cloud: { provider: "copilot-cli" | "gemini" | "github-models", copilot?: { command?: string (default "copilot"), args?: string[] }, gemini?: { model, apiKeyEnv (default "GEMINI_API_KEY") }, githubModels?: { model, tokenEnv } }`.
   - **Copilot CLI (decided, main way):** run the CLI non-interactively with the prompt (find its non-interactive prompt option from `copilot --help` on this PC if installed; otherwise make the args configurable and document the expected form), in a **new empty temporary folder** that is deleted afterwards, no tools allowed if the CLI has such an option, time limit; read the answer from stdout.
   - **Gemini API:** direct HTTP `generateContent` with the key from the env var (never logged).
   - **GitHub Models:** OpenAI-compatible chat endpoint with a token from an env var (fallback only).
2. **Redaction (decided):** default kinds — RTL module/signal/port names (from the project's `.v/.sv/.vhd` via the existing repo map or a regex scan), register/memory addresses (`0x…`), IP addresses and host names (including configured hosts), file paths and folder names, FPGA part numbers, plus the user's own words. Each kind can be switched off; entries can be edited, added and deleted (decided). Stored in `config.local.json` → `cloud.redaction: { kinds: { modules: true, ... }, words: [...], keep: [...] }` (`keep`: words never replaced). Placeholders are stable per message (`MOD_1`, `SIG_3`, `ADDR_2`, `HOST_1`, `PATH_4`, `PART_1`, `WORD_5`); the reply is mapped back.
3. **Tool `ask_cloud(question, context?)`** for agents that list it (add to `fpga`, `general`, `dpu`, off by default). Flow: redact → **preview** to the user through the existing ask/approval flow showing exactly the outgoing text, with Send / Edit / Cancel (edit lets the user change the text) → send → map back → return the answer. Policy per project in `project.json`: `cloudPolicy: "never" | "ask" | "auto"`, default `"ask"`; `never` makes the tool refuse with one line; `auto` skips the preview but still redacts and logs.
4. **Log:** every outbound message (redacted text, provider, time, reply length) appended to `.agentbench/cloud-log.jsonl` in the project.
5. **Gear Harness group:** "Cloud helper" switch (off by default; off = tool absent), provider choice, and "Edit redaction list…" opening a small editor (kinds on/off, words add/edit/delete, keep list) that saves to `config.local.json`. Keep it compact.
6. Docs: `docs/HOWTO.md` (set up Copilot CLI or Gemini, the redaction list, policies), `docs/GUIDE.md` and `web/src/guide/steps.ts` together.

## Tests

Redaction and mapping back for each kind; kinds off; words add/delete; keep list; preview Edit and Cancel; policy never/ask/auto; log written; Copilot CLI runs in an empty temp folder that is removed; Gemini request shape with a fake HTTP client; key never appears in logs or errors.

## Checks

`npx.cmd tsc --noEmit`, `npx.cmd tsc --noEmit -p web/tsconfig.json`, `npm.cmd run web:build`, `npx.cmd vitest run --testTimeout=90000 --hookTimeout=90000` with `C:/iverilog/bin` on PATH. Report whether `copilot` is installed here and its non-interactive option.

Round notes: `docs/rounds/2026-11-29-cloud-helper.md`.
