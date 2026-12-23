# Where a person should be asked: agent and factory

Status: analysis and plan. Step HT1 was implemented, measured worse than without it, and reverted (see the evidence log in [the active plan](HARNESS-IMPROVEMENT-PLAN.md)); HT2–HT6 are not started.

## The problem in one paragraph

A local model that is unsure does not stop: it guesses, and the guess is only seen when the user approves or reads the result. In the RFSoC board ILA runs of 2026-12-23 the model guessed which streams to watch (2 or all 16), one core or two, the clocking wizard's clock instead of its `locked` output, which streams are ADC and which DAC (it swapped them), and whether to start a Vivado build nobody asked for. Each guess changed the result. The approval card came after all of them, so the user could only accept or decline a finished change.

## What exists today

| Where | What the person sees | Who answers when nobody is there |
|---|---|---|
| Agent: `ask_user` tool | A question card in Work (EN/JA) with an answer box and "Use the assumption"; the run's clock pauses while it waits; 2 questions per run by default (`maxQuestions`) | The tool returns "No one can answer now. Continue with your assumption and state it in your final summary." |
| Agent: approval cards | `bd_apply` always (even with "allow all"); `run_shell`, file edits and builds depending on the approval setting | No card can be shown, so nothing is applied |
| Agent: decline | "The user declined … ask what they want instead." | — |
| Agent: final summary | The model's own words | — |
| Factory: before starting (`src/factory/auto.ts`) | Stops with one question when the project, target, instance, simulation set or stopping point is ambiguous or contradictory, and lists the candidates | Nothing starts |
| Factory: plan card | The scope, the files that may change and the checks, for approval | Nothing starts |
| Factory: workers (RTL, testbench) | Nothing: `ask_user` is on the candidate's safe list but no factory agent has it | — |
| Factory: handoff | Findings and limitations | — |

Gaps:

1. **The FPGA agent cannot ask.** Only the General and Network agents list `ask_user`. None of today's 12 FPGA runs asked anything.
2. **The agent's instructions push actions nobody asked for.** "When the project has no build tools, use vivado_build …" made one run request a full build after a block-design change.
3. **Questions are free text only.** The model knows the candidates (the 16 streams it read from `bd_info`) but the card cannot offer them as choices.
4. **Assumptions are not shown together.** When nobody answers, the assumption lives in the trace and, if the model remembers, its summary.
5. **The factory asks only about scope, before it starts.** A worker that meets an unclear requirement (a width, a reset polarity, which of two readings of the spec) guesses; a run that keeps failing spends its budget instead of asking.

## When to ask (the rules)

Ask when **all** of these hold:

- the request leaves a choice open, and
- the choice changes the result (which signals, how many, one block or several, which clock domain, a width, a polarity), and
- the project cannot answer it: the model has **looked first** (`bd_info`, `read_file`, `search_code`, `ip_pins`, `knowledge_search`).

Also ask (or stop) when:

- the next step is long or costly and the user did not ask for it (a full build, a long simulation sweep);
- the same goal failed several times in a row: ask instead of trying a fourth variant;
- a check the user expects cannot run here (no licence, no board): say so plainly; this is a report, not a question.

Do **not** ask:

- what a tool can tell (pin names, IP parameters, which clock drives a block);
- for permission the approval card already asks for;
- more than the budget allows (2 per run): pick the question whose answer changes the most.

## How to ask

- One short question, with what was found ("The design has 8 DAC streams on /asg and 8 ADC streams on /rfdc. Watch all 16, or which?") and the assumption the model will use if nobody answers.
- Choices as buttons when the model can list them (HT2), plus free text and "Use the assumption".
- The clock pauses while the card waits (exists).
- Unanswered: carry on with the assumption, and list every assumption in the final summary and the handoff (HT3).
- Same implementation for English and Japanese; questions in the user's language.

## In the factory

| Point | Ask about | When nobody is there |
|---|---|---|
| Before writing any RTL (HT4) | Open points in the spec that change the design: widths, reset polarity and style, latency, interface protocol, which of two readings | Record the question and the assumption on the plan card and in the handoff; do not stop |
| Plan card (exists) | Scope, files, checks | Nothing starts |
| Repeated failure (HT5) | After the same check fails N rounds: show the failure and ask whether to change the approach, relax the scope or stop | Stop with the evidence instead of spending the rest of the budget |
| Handoff (HT3) | Every assumption made, for review | — |

Unattended factory runs and benchmarks never wait: a question becomes a recorded assumption. Benchmark and frozen tasks are not changed; the agent's `ask_user` is a chat tool, so it is not offered in benchmark runs.

## How to measure without overfitting

- The person's answers are written **before** each run, from the request's own words only, never from the answer folder. Anything the request does not settle is answered "Use the assumption".
- Score: validated change, correct against the private answer folder, number of questions, whether a question was needed, time.
- Include a request that is already clear (the native ILA on `locked` and the reset): the model should not ask there.
- One run each is a small sample; report counts, not rates.

## Steps

| ID | Step | Status |
|---|---|---|
| HT1 | FPGA agent gets `ask_user` in chat sessions, with the rules above in its instructions and the block-design guide; no unasked builds | Reverted (measured worse on the ILA task: 0 of 3 against 3 of 3; evidence log, 2026-12-23). A narrower version (ask only which signals, before the first bd_apply) is not started |
| HT2 | Choices on the question card (`choices:` argument, buttons, EN/JA) | Not started |
| HT3 | Assumptions collected from unanswered questions into the final summary and the factory handoff | Not started |
| HT4 | Factory: spec questions before RTL, recorded on the plan card when unattended | Not started |
| HT5 | Factory and agent: ask or stop after repeated failure of the same goal | Not started |
| HT6 | Re-measure HT2–HT5 with pre-written answers, EN and JA | Not started |
