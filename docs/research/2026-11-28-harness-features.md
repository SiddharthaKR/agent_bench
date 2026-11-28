# What other coding harnesses do, and what Agent Bench should take (2026-11-28)

Sources: the Claude Code docs, Google's Antigravity codelabs and blog, the Aider docs, the Cline docs, and two papers on edit formats (links at the end). Several details come from secondary write-ups and are marked as such. Judged against Agent Bench's goal: local models with small contexts, on one machine that serves one request at a time, doing FPGA, DPU and GPU work.

## Take

| Feature | Where it comes from | Why it fits here | Where in the plan |
|---|---|---|---|
| **A project instructions file read at every session start** | Claude Code `CLAUDE.md`, loaded each session and surviving compaction | Rules and facts the user writes once (tool paths, coding standard, board, "never edit tb/"). They are outside the history, so trimming and summaries never lose them | 2d: `AGENTS.md` in the project root (the shared name several agents read), plus the agent's own `.agentbench/NOTES.md` |
| **Compaction near the limit, with a summary** | Claude Code compacts the conversation when it nears capacity (the threshold comes from community guides) | Local contexts are small; the summary keeps the goal and decisions | 2d (already there) |
| **Checkpoints: a snapshot of the files after each step, restore files, chat or both** | Cline; separate from git commits | Local models make more wrong edits; one click back to before a bad step is worth more than any prompt trick | **New, 2e** |
| **Plan (read-only) and Act modes; you approve the plan** | Cline Plan & Act; Antigravity's implementation plan and task list | A human gate for real project changes (Vivado, PyRPL): you see the plan before files change. Not for VerilogEval: plan-first scored lower there (22.3 against about 24) | **New, 2e**, off by default; measured on the project task set |
| **A walkthrough at the end: what changed, which checks ran, the results** | Antigravity's walkthrough artifact | Built from the trace by code (no extra model call), so it costs nothing and is always true | **New, 2e** |
| **A repo map: a short, token-budgeted list of files and their modules and ports, from tree-sitter** | Aider's repo map | Big Vivado and PyRPL repos do not fit in a small context; a map lets the model find the right file without reading everything. Tree-sitter has Verilog/SV, C/C++, Python and Tcl grammars | Phase 4, next to project search |
| **Whole-file or line-range edits, not diffs** | Aider: whole-file is the easiest format for weaker models; a paper found whole-file output the most stable; another found diff formats fail to apply more often with weaker models | Agent Bench already uses `write_file` and `replace_lines`; keep them, and measure again on the big models | No change; Phase 1 measurement |
| **Subagents with a fresh context** | Claude Code subagents | Already exist (testbench, verifier) | 2d (already there) |

## Hermes Agent's self-improving loop (judged separately)

What it does (Nous Research docs and several community write-ups):
- After a task it judges the run, writes the steps that worked into a skill (`~/.hermes/skills/<name>/SKILL.md`), and patches skills that failed in use.
- It shows only skill names and one-line descriptions until one is needed.
- A curator prunes skills nobody uses.
- The model weights never change; the learning is in the skill files.

Verdict: **take a guarded version.**
- Skills from real sessions fit Agent Bench: its skills already load on demand, and most of its gains came from short domain notes (resets, state machines, registers).
- A small model judging its own run will save wrong lessons, the same risk as automatic memory. So in Agent Bench:
  1. After a session that ends in a passing check, the agent **proposes** a new skill or a patch to one. It is built from the trace: what failed, what fixed it, and the check that proved it.
  2. You approve, edit or decline it on the Skills screen. Nothing changes without you.
  3. Before it goes live for everyone, it runs on the dev set or the project task set, and it is kept only if the score does not drop (the same rule as every harness change).
  4. Skills unused for a long time are listed for you to remove; none are removed automatically.

## Leave out, for now

| Feature | Where it comes from | Why not now |
|---|---|---|
| Several agents working in parallel | Antigravity Agent Manager | Ollama and LM Studio here answer one request at a time; parallel agents just queue (experiments V, W and Y lost on time for this reason). Revisit if the Mac Studio serves in parallel |
| Hooks: user scripts at each step | Claude Code hooks | Command tools and the existing checks cover the FPGA needs; add only if a real use appears |
| Browser recordings and screenshots in the walkthrough | Antigravity | Hardware work has no UI to record; the walkthrough shows sim, lint and synth results instead |
| Automatic memory written from your corrections | Claude Code auto memory | The notes file does this in a form you can read and edit; an automatic version can add wrong facts that a small model then trusts |

## Sources

- Claude Code memory: https://code.claude.com/docs/en/claude-md
- Claude Code context window: https://code.claude.com/docs/en/context-window
- Compaction threshold (community guide): https://ytrofr.github.io/claude-code-guide/docs/guide/42-session-memory-compaction.html
- Antigravity launch post: https://developers.googleblog.com/en/build-with-google-antigravity-our-new-agentic-development-platform/
- Antigravity codelab: https://codelabs.developers.google.com/getting-started-google-antigravity
- Aider repo map: https://aider.chat/docs/repomap.html
- Aider edit formats: https://aider.chat/docs/more/edit-formats.html
- Cline checkpoints: https://docs.cline.bot/core-workflows/checkpoints
- Cline Plan & Act: https://docs.cline.bot/core-workflows/plan-and-act
- Hermes Agent docs: https://hermes-agent.nousresearch.com/docs
- Hermes learning loop (community): https://dev.to/nilambuilds/the-anatomy-of-a-self-improving-ai-agent-how-hermes-agents-closed-learning-loop-actually-works-4jk7
- Hermes skills and memory guide: https://betterstack.com/community/guides/ai/hermes-agent.md
- Edit formats in multi-turn code generation: https://arxiv.org/pdf/2510.13859
- Diffs against whole files (Flutter/Dart): https://arxiv.org/pdf/2609.05779
