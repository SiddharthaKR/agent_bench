# Phase 3: import skills and MCP servers, choose tools per agent, skills learned from sessions

You work alone; nobody can answer questions. Read `briefs/common.md` (follow its "Test first (TDD)" section), `docs/plan-big-models.md` (Phase 3), `src/skills.ts`, `src/mcp.ts`, `src/agent-store.ts`, `src/shared/agents.ts` and `web/src/agents/AgentsScreen.tsx`. Smallest complete change; extend the existing Agents screen and agent store, no new dependencies. When a choice is not settled here, take the smaller option and list it under "Choices I made" in `docs/rounds/2026-11-28-phase3.md` (write it as you go). Do not commit. Do not touch `config.local.json` except through the code you write for item 2.

Today:
- Skills are `agents/<agent>/skills/<name>.md`, with a header that allows only `name`, `description` and `always`. Any other header line makes the loader skip the file silently.
- MCP servers are listed per agent in `agent.json` (local programs over stdio, with `name`, `command`, `args`, `env`, `enabled`).
- Agents are edited on the Agents screen. When the app is installed, agent edits go to the user data folder (Phase 2f).

**Every failure case below needs a test**, not only the success case.

## 1. Import skills

On the Agents screen, for the selected agent: **Import skill** with three sources:

- **A `SKILL.md` file** (Claude style), or **a folder** holding one or more `SKILL.md` files (in subfolders too).
- **A git URL:** run `git clone --depth 1` into a temporary folder, find the `SKILL.md` files, then delete the temporary folder.
  - A time limit of 60 s.
  - A clear error if `git` is missing or the clone fails.
  - Only `https://` URLs.

Then:
- **Preview** what was found (name, description, size). The user picks which to import.
- **Convert** each to this app's format:
  - Keep `name` and `description`, and set `always: false`.
  - Other header lines become a short `<!-- imported: license: MIT, source: <url or path> -->` comment at the top of the body.
  - If a skill has files beside its `SKILL.md`, copy them to `skills/<name>/` and tell the skill text where they are.
- **Limits:**
  - Names must match `^[a-z0-9][a-z0-9-]{0,63}$`; otherwise suggest a cleaned name.
  - A name already in use asks to replace it or rename.
  - Body at most 50 000 characters; supporting files at most 2 MB in total.
  - Never write outside the agent's `skills/` folder, even for paths like `../` or links.
- The loader must **report** a skill it skips (a `note` with the file and the reason) instead of skipping silently.
- On the Agents screen, each skill can be turned on or off for the agent and edited.

Tests first:
- conversion of a real Claude-style `SKILL.md` with extra header lines
- a folder with two skills and a supporting file
- bad names, too large, path escape, an existing name
- the git path with a local bare repository: no network in tests
- git missing or failing gives a clear error
- the loader reporting a skipped file

## 2. Add MCP servers easily, and choose their tools

- **Add an MCP server** to the selected agent from:
  - a form (name, command, args), or
  - **pasted JSON** in the formats other tools use: Claude Code or Claude Desktop `{"mcpServers": {"name": {"command", "args", "env"}}}`, and VS Code `{"servers": {"name": {"type": "stdio", "command", "args", "env"}}}`.

  Several servers in one paste are fine. A server with a `url` (HTTP) is listed as "not supported yet" and is not added.
- **Secrets stay out of git:** `env` values go into `config.local.json` (git-ignored) under `mcpEnv.<agent>.<server>`, and the agent file keeps only the names. When the server starts, they are read back from there.
- **Test connection:** start the server, list its tools (name and one-line description), and stop it. Time limit 20 s, with the error shown if it fails.
- **Choose tools:** per server, a checkbox per tool. The agent file stores `tools: ["a", "b"]`, and only those tools are given to the model. All tools is allowed but shows a warning that many tools slow local models.
- Tests first:
  - parse both JSON formats, several servers, a URL server refused
  - env values written to the local config, not to `agent.json`, and read back
  - the tool allowlist applied, so only the chosen tools reach the agent
  - test connection with a tiny fake stdio server written in the test
  - a server that never answers times out

## 3. Skills learned from sessions (a guarded version of Hermes Agent's loop)

- When a turn's walkthrough (Phase 2e) shows a check that **failed and later passed** in the same turn, the walkthrough card offers **Propose a skill**.
- It makes one model call (the session's server) with a short fixed prompt and the turn's failing check output, the change that fixed it, and the passing check. It drafts a skill: a name, a one-line description of when to load it, and at most 200 words of rule, written generally rather than about this project's file names.
- The draft opens in an editor. The user can **save** it (as a new skill, **turned off** for the agent until they turn it on), **edit**, or **discard**. Nothing is saved without the user.
- The skill text records where it came from (session id and turn).
- Tests first:
  - the button appears only when a check failed and then passed
  - the draft prompt contains the failing output and the fix
  - saving writes a skill that is off
  - discard writes nothing
  - a failed model call shows an error and writes nothing

## Checks

`npx.cmd tsc --noEmit` (root and `web/`), `npx.cmd vitest run` with `C:/iverilog/bin` on PATH (2 quality tests fail on this PC from its local config before your change; say if anything else fails), `npm.cmd run web:build`. Report the counts, each new test and that you saw it fail first, and confirm that the existing agent, session, workflow and VerilogEval tests pass unchanged.
