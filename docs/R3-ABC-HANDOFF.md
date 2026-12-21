# R3 handoff for Claude — target selection, independent verification and repair decisions

Use alongside the active R3 checkout's execution queue. Inspect current jobs, branch and uncommitted work first. Preserve other sessions' files and results. The A–D follow-up starts from R3 `47ca579`. Review the latest evidence before launching a new trial.

## D — Improve the next repair decision

1. Replay the rejected revision with the same project checks. Confirm the first failed signal, expected and actual bits, occupancy, round and changed lines. A timeout has no measured value. A coverage miss, invalid bench, stale input or missing tool gets no arithmetic diagnosis. Leave the existing retry budget, scope and approvals intact.
2. Use the existing error hints setting. In the small-file retry path of `src/workflow.ts`, bind the diagnostic to that round's exact single .sv revision. Ask `src/factory/repair-width.ts` only about a named mismatch in that source. Skip ambiguous declarations, casts, macros and unsupported expressions. Show the worker the operands, declared range, comparison context and a question about wrap. Never supply the solution or infer the configured depth from a default.
3. Check the actual worker request. First attempt, hints disabled, different file or revision, timeout alone and unrelated signals must receive no width hint. A matching failed subtraction against a typed int receives one. Count generated, attached and delivered separately. Preserve the first failure and prior attempts. Keep English and Japanese requests on the same code path.
4. Keep A–C controls green. Exercise nested parents whose module names differ from instance names. Require a sampled reset when declared and a checked full boundary without a drain. Disallow unknown observations as proof. An end snapshot cannot transfer data. A different elaborated numeric parameter, bench-printed monitor line or later clock after failure cannot authorize repair. Keep the public scoreboard and wrong-wrap negative control unchanged.
5. Freeze the revision. Compare one separately labelled public Agent → Work handoff → Factory run to abc-2 with the same GPT-OSS 20B LM Studio profile, 16,384 context, temperature 0.2, default reasoning and three repair attempts. Check Icarus and Vivado availability first. Approve only the chosen child definition and synthesis. Record route, actual hint receipt, revisions, rejection reasons, simulation verdict, build proof and original hashes. A pass without hint receipt demonstrates the path and gives no evidence of hint effectiveness.
6. Stop at the first blocker. If no hint fired, inspect the actual rejected expression and replay it offline before expanding detection. If delivered but ineffective, compare the next decision against the same saved failure. Do not add a general RTL prompt, increase retries or expose a reference implementation. One verified trial earns a single-run result. Assess repeatability separately.

## D2 — Offline simultaneous-transfer replay

Live d-1 (`8e1aa1c`) delivered the hint and drew a relevant edit but ended 0/1. The third candidate wrote the counter in separate nonblocking statements, so simultaneous transfers lost increments. Implemented offline at `28582d4` and `9d9f020`: the replay localizes candidate 3 (1/1) with 0/3 false positives. Live d2-1 and d2-2 stopped on LM Studio infrastructure. Live d2-3 verified 1/1 with real Vivado synthesis; the hint was delivered once. See the evidence log.

1. Build a synthetic replay of a simultaneous read and write on the saved d-1 failure. Prove with Icarus, in EN and JA, that the later nonblocking assignment wins.
2. Put the first divergence (cycle, signal, expected and actual, occupancy, changed lines) in the failed-candidate review.
3. Distinguish mutually exclusive conditions from ones that can hold together. Only a reachable overlap gets the diagnosis.
4. Derive everything from the rejected source. No hardcoded module, signal or instance names and no supplied solution.
5. Send no hint once the repair budget is spent.
6. Require a measurable candidate-decision improvement on the saved failures before any new live trial.

## Outcome to demonstrate

Open a nested Vivado project and request “The FIFO in stream_top holds only 15 words instead of 16. Fix it and run synthesis only.” Also replay 「stream_top の FIFO が 16 ワードではなく 15 ワードしか保持しません。修正して、合成のみ実行してください。」. The approved child definition can be repaired while the wrapper remains the integration top. A bad generated test cannot justify editing RTL. A correct repair must pass independent simulation before real synthesis. Decline apply. No implementation, bitstream or hardware action for these tests.

## Divide the work

Claude leads integration. Spawn three subagents for A, B and C. First agree on the data passed between them. Work in isolated worktrees or non-overlapping files. Only the lead edits shared planner, driver, workflow, Work UI, shared APIs, integration tests and plan. Let each subagent own a focused helper and its tests only where existing code needs extending. Reuse existing types and mechanisms. Do not create a new framework. Share failing controls before coding. Run real model and Vivado jobs serially.

### A — Identify and authorize the repair target

- Reproduce the scope problem in `s2-3` and `s2-4-ja`. Inspect `src/factory/auto.ts`, project facts, existing instance matching, `trace_drivers` and the plan preview. Wrapper clock discovery and the S2 writer tool fix already exist.
- Resolve reachable instance paths from the selected XPR, design fileset and top. Keep verification top, instance path, module definition, source location and resolved parameter overrides separate. Use actual connectivity and independently failing checks to narrow choices. Preserve ambiguity for generated, encrypted, external or unresolved modules.
- For the public case show `stream_top → u_fifo → sync_fifo`, the affected source and other instantiations of that definition. Offer an explicit child-definition choice on the existing approval card. Do not silently expand wrapper-only permission. Keep parent-only parameter edits working. If sharing a definition changes siblings, explain the impact and require approval for that scope. Findings are advisory. A named child is not automatically the cause.
- Bind the selection to the reviewed project revision and revalidate on execution, retry and resume. Reject stale selections before dispatch. Test one and multiple children, duplicate names, shared definitions, different parameter overrides, wrong project, changed hierarchy, cancellation and read-only mode. Assert only the approved file is editable and the wrapper remains the build top.

### B — Establish what the test must demonstrate

- Reuse the protected goal, simulation configuration and project evidence. For the first slice support one synchronous bounded queue with explicit semantics. Resolve a contract from a trusted project check or approved specification. Include the instance and parameters from A, requirement or assertion identity, capacity, ports, reset, sampling point, transfer policy and source revisions. If a necessary fact is missing, ask a narrow question or classify it as unresolved. Do not infer capacity policy from the faulty implementation.
- Agree with C on a minimal per-cycle observation from a harness-owned monitor. Record cycle, reset, offered input, actual input acceptance, actual output transfer and observed flags at the defined sampling point. The evaluator owns expected readiness, occupancy and transfer order. Keep those independent of the model and DUT's proposed expected values. Distinguish the reference's expected transfer from the DUT's actual transfer. Stop at the first discrepancy.
- Reproduce the failing overnight stimulus. Holding the sink ready while valid output drains can leave the queue nearly empty. Sixteen offered writes alone do not prove it is full. On a capacity-16, no-drain control, present word 16 after 15 stored. A premature refusal is a real defect. Do not require 16 successful writes to prove that failure. Check full-boundary and simultaneous behavior against the stated policy.
- Return demonstrated mismatch, pass with coverage, or inconclusive with reason. Separate invalid benches and infrastructure failures. Check reset, idle, drain, stalls, overlap, unknowns, wrong parameters and insufficient stimulus. Prove invalid expectations on a known-good public control offline. Never give the solver a golden solution or require a golden DUT in real projects.

### C — Execute independent verification

- Inspect `judgeReproduction`, `acceptReused` and baseline selection in `src/factory/auto-driver.ts`. Reuse the protected public scoreboard in `test/fixtures/a6-replay/` unchanged. First prove that a uniquely mapped failing project assertion can qualify S1 even when no exact port was typed. Require a traceable link from the requested behavior to A's target and B's requirement. A lone failing bench or keyword match is insufficient.
- When no qualifying check exists, test S2 on a separate disposable control. Keep the harness scaffold and restricted `tb_checks` worker. Collect observations for B independently of worker-printed labels. A failure on the original is insufficient if the stimulus contradicts the claim. Reject or return an invalid bench only to the bounded writer. Stop inconclusive when the contract cannot be resolved. Do not charge RTL attempts or build in either case.
- Freeze the validated checks, dependencies, target and parameters. Recheck the candidate with the same applicable checks and project regression. Exercise capacity, blocked transfers, ordering, simultaneous operations and repeated wrap. Preserve the wrong-wrap negative control. Only fresh passing evidence for the exact candidate permits requested synthesis. Distinguish diagnostic, coverage, timeout and infrastructure outcomes.
- Start with existing Icarus and project checks. Defer additional cocotb, formal, Yosys, DSP and model-prompt work. Do not weaken existing checks, tune fixtures, expose hidden evaluation inputs or add a mandatory dependency.

## Lead integration and exit tests

1. Capture failing-first replays in the nearest existing suites, particularly `test/factory-auto.test.ts` and `test/factory-verification-gaps.test.ts`. Use separate files for new isolated helper tests. Avoid editing another session's pending tests. Check the real Work request and tool permissions, including English and Japanese previews.
2. Assert actual worker and build counts. A mapped scoreboard skips the writer and reproduction. An unmapped request cannot silently reuse unrelated evidence. Draining and contradictory benches trigger zero RTL and build calls. An ambiguous target or rejected scope triggers zero writes. Changing a protected input blocks stale execution.
3. Replay good controls, original failure, wrong wrap repair and correct repair through the runner with scripted workers and real Icarus. Both known-bad reproducer examples must be rejected as evidence for premature full. Explicitly test that the corrected design passes the trusted contract. Report missed legitimate defects as well as false alarms.
4. Run focused Windows regressions with `npm run test:windows -- <files>`, both typechecks and relevant UI tests. Record pre-existing failures separately. Report each route exercised, approval outcome, script and revision identities, checks, guard outcomes and original hashes.
5. After offline acceptance, freeze the revision and run one fresh, separately labelled public Work trial with real Vivado synthesis only if independent checks pass. Preserve the same model budget and do not preload the fix. Report whether S1 or S2 actually ran. A scripted repair, verify-only build or offline replay earns no live repair credit. Stop identical attempts at the first blocker.
6. Update the R3 queue and evidence with results, remaining uncertainty and one next action. Commit scoped changes separately. No push, merge, edits to personal projects or unrequested deployment.
