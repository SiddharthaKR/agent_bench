# Ideas group A: agent and evaluation

Read `briefs/idea-common.md`. Notes letter `a`. Other builders own U1, R1 (group B) and F1, F2, F3, C1 (group C).

- **E1** Paired wins and losses per model (`examples/eval/src/report/analyze.ts` and the report script/screen that shows raw vs harness). Held-out stays aggregate only.
- **R2** Mark checks that ran before the last edit (`src/walkthrough.ts`, and where the walkthrough is shown in the web UI).
- **A1** On a failed tool call, show the exact correct call skeleton from the tool's definition (`src/agent.ts`). Count whether the next attempt parses (record it in the trace).
- **A2** Optional symbol/filename query for `repo_map` (`src/repo-map.ts` and its tool definition); empty query keeps today's output exactly.
