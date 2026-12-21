# Japanese desktop scope

Decision agreed 2026-12-16.

- Add an opt-in Japanese edition of the existing Agent Bench desktop app.
- Japanese navigation exposes only Work (作業), Agents (エージェント) and Traces (トレース). The English edition retains its existing screens.
- Translate interface labels, buttons, help text and interface messages with a local dictionary. Preserve project filenames, source code, commands, raw logs, tool output and model identifiers.
- Request Japanese prose from the model in Japanese-mode sessions; do not translate or rewrite its code or tool output. This is a language preference, not a correctness guarantee.
- Support a flag for launching Japanese mode and a flag for building shareable Linux AppImage and Debian installers. Japanese installers default to Japanese and have distinct names/output locations so earlier English installers remain available.
- Keep the implementation small. No translation service, new model, model download, background translation, UI redesign or engineering-validation changes.
- Preserve ongoing development and live sessions. Work in reviewable commits: record this decision, implement localization/launch behavior with regression checks, then qualify and record Linux artifacts.
- The window title stays English ("Agent Bench — <user>") in both editions, by decision on 2026-12-17.
- Report actual checks and remaining gaps. Existing release evidence does not qualify the changed Japanese candidate. Installed Vivado and actual model-server acceptance remain separate gates.

Implementation commands, installer paths, hashes and verification results will be added after they exist.

## Commands

Launch the development app in Japanese: `npm run desktop -- --japanese`.

Build Japanese Linux AppImage and Debian packages on Linux: `bash scripts/linux/build-desktop.sh --japanese`. Packages go to `dist-desktop-ja/`, default to Japanese and use a separate application identity/profile. The English build command and `dist-desktop/` remain unchanged. An installed Japanese app can be launched with `--english` for troubleshooting.

Translation is synchronous local dictionary lookup at interface render time. It makes no requests, creates no observers and adds no model translation calls. New Japanese sessions receive one prose-language instruction in their system prompt, persisted with the session's creation request. Existing session prompts are not rewritten. Raw diagnostics, tool/skill names and author-written descriptions retain their original language; Japanese prose quality depends on the configured model.

Ongoing rule: every future fix, change and improvement must account for both Japanese and English. Translate new interface text, check Japanese layout, share runtime behavior, and cover both locales in relevant regressions. Any exception or unavailable check must be explicit.

## User guide

A beginner usage guide for the Japanese edition, written in Japanese: [USAGE-GUIDE-JA.md](USAGE-GUIDE-JA.md). It uses the labels shown in the Japanese app, including the project setup dialog and every Settings row. `test/starters-ja.test.ts` fails when a new starter, field or option has no Japanese entry.
