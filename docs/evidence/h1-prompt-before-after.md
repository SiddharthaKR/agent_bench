# H1 system prompt before and after

Built-in FPGA profile, tools restricted to `read_file`, `replace_lines`, `write_file` (the factory RTL repair step). Sanitized: only the built-in prompt text and the tool list; no task, path or run data.

## Before (instructions block, unchanged for every tool set)

```text
- Load the matching skill before you write: fixed-point ... (use_skill is not offered)
- ... Run it with run_sim (run_sim also compiles) and fix the design until every test passes.
- ... Run compile after every edit, check the design against the spec line by line, then finish.
- Only when the task asks for a testbench: create it with tb_skeleton and add the checks with tb_checks ...
- Ask verifier to diagnose a failing simulation you cannot explain after two fixes.
- (verilog-rules skill) Compile after edits, simulate the testbench, and read failures before claiming success.
Tools: read_file, write_file, replace_lines
```

Five instructions name tools the worker cannot call. Dec 9 traces counted 37 unavailable `run_sim` calls in 120 requests.

## After (same tool set)

```text
- Read the spec or the file before you change it.
- For files of at most 150 lines, rewrite the whole file with write_file instead of replace_lines.
- A testbench that is given is the judge: never edit or replace it. You cannot run it yourself; fix the design to match the spec and the checks you can see.
- When no testbench is given and the task does not ask for one: do not write one. Check the design against the spec line by line, then finish.
- Save every change with write_file, then finish. Code in your reply is not saved.
- When everything passes, reply with a short summary and no tool call.
- (verilog-rules skill) Check your work with the tools you have, and read failures before claiming success.
Tools: read_file, write_file, replace_lines
```

With all tools available the original run_sim, compile, skill, testbench and verifier lines are still present. Source: `agents/fpga/prompt.md` uses `[needs: ...]` and `[without: ...]` line markers, resolved in `loadAgent` (`src/agent.ts`) against the final tool set.
