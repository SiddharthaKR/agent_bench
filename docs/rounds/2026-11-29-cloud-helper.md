# Private cloud helper (item 10a)

## What was built

The `ask_cloud` tool redacts the question, shows the user the exact outgoing text (Send, Edit, Cancel), sends it through Copilot CLI, Gemini or GitHub Models, maps placeholders back in the reply and logs each message to `.agentbench/cloud-log.jsonl`. The gear menu has the switch, provider choice and redaction editor. Mode B and the MCP server (10b) are not started.

## Decisions to confirm

- Copilot CLI is not installed here, so its non-interactive option (`--prompt`, with `--silent` and `--available-tools=__none__`) comes from the code's assumptions and is untested against the real CLI. Tests use a fake runner.
- Configured provider keys found in outgoing text (including a user edit) are replaced with `[redacted]` before the preview, send and log.

## Checks

Root and web type checks, and the full Vitest run, were run before the commit.
