# Plan: Agent Bench for big local models (draft, awaiting approval)

Goal: Agent Bench is the best way to do FPGA development with local models, better than VS Code + Copilot, opencode and Hermes agent. From now on it is built for the office models: gpt-oss-120b and Qwen 27B on the Mac Studio (LM Studio), and Gemma 4 26B on 172.20.1.126. Code is built and checked on the laptop; you run and measure on the servers.

Guiding rule (from *Building Effective Agents*): the simplest thing that works, and add a step only when an eval shows it pays. Every phase ends with a number on dev, confirmed on held-out.

## Phase 1: Big models work well (first)

What is wrong today: the settings were tuned for a 4B model. On Gemma 26B the harness tied raw (62% vs 63% on 156) and lost about 32 problems per run to the 120 s limit.

1. **Model profiles.** Each server entry gets its own time limit, reply cap, context size and thinking setting, so `-t` no longer has one value for all models. Entries ready for `mac-gptoss`, `mac-qwen` and `office` (Gemma 26B); you fill in the address and model IDs.
2. **gpt-oss and Qwen specifics.** gpt-oss reasons in its own channel (`reasoning_effort` low, medium or high); Qwen has thinking on or off. Make sure the agent reads their tool calls and drops the reasoning text from the context.
3. **Measure.** One script, `server_run.sh`, per model: raw and harness on dev and held-out, with `deck_numbers.mjs`. Also report the 95th-percentile time and tool calls per problem (guide, 12.3).

Done when: for each of the three models we have raw and harness numbers, and the time-outs are under 5%.

## Phase 2: Cheap-first workflow

From the guide (escalate only when needed) and your 26B numbers (raw is already strong):

1. Ask once, as raw does, and write the file.
2. Compile, lint, port check. If all pass, finish: raw speed.
3. If any fails, start the agent loop with that error and its hint.

It is built as a workflow (`workflows/cheap-first.json`) with the existing step types, plus one new step type if needed. It is measured against raw and the plain harness on each model. Kept only if it beats both, or matches the better one in less time.

## Phase 3: Real project work

Your own multi-file FPGA projects, not one module per task:

1. **Investigate first:** run Agent Bench on one of your real projects (you choose which) and list what breaks. Candidates: finding files in a big repo, editing several files, your own sim/lint/synth flow and project scripts, long logs.
2. **Likely additions,** each decided with you after step 1:
   - project search (`grep`, file list)
   - your build commands per project (a `project.json`)
   - a diff to approve before files change
   - a short notes file the agent keeps per project (guide, 2.4)
3. A small project task set with hidden checks (your own `evals/`), so project work is measured like VerilogEval.

## Phase 4: Clearer UI (lower priority)

1. Walk through each screen with you and note what confuses you: Work, Workflows, Agents, Results, Trace.
2. A design pass (layout, names, one main action per screen). A mock-up for approval first, then the build.

## Open questions (asked one at a time before each phase)

- The Mac Studio address and the exact LM Studio model IDs (fill in on the server; I will leave placeholders).
- Phase 3: which real project to try first.
- Phase 4: which screen confuses you most.
