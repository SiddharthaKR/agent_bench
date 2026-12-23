# Hybrid FPGA Factory: implementation plan

**Current execution order, 2026-12-09** — Follow the [active harness improvement plan](HARNESS-IMPROVEMENT-PLAN.md#execution-queue). Shared reliability comes first. Use §39 for the implementation record. The original review request and earlier milestones below are historical context.

**Original status:** proposal for review
**Primary reviewer:** the project reviewer  
**Product:** Agent Bench  
**Date:** 2026-12-05  
**Scope:** a long-running, local-first FPGA development workflow that coordinates specialist agents, deterministic tools, two model servers, fresh replicas, takeover policies, optional human intervention, persistent evidence, and safe recovery.

## Review request

Please review this as an architecture and delivery plan, not as a request to implement it immediately. In particular, challenge:

1. whether the design reuses the existing workflow, subagent, escalation, trace, evidence, run-store, and Try on both code instead of creating a second orchestration system;
2. whether failure and resume semantics are deterministic enough to survive process restarts, server loss, malformed local-model output, and partially written artifacts;
3. whether replicas can run without corrupting shared files or promoting an incorrect candidate;
4. whether the proposed schema is smaller than the feature set requires and can be introduced compatibly;
5. whether each phase has a measurable acceptance gate and a realistic rollback boundary;
6. whether the DMA reference workflow tests the orchestration system rather than merely testing one favorable RTL task;
7. which parts should be cut from the first release.

Please classify findings as blocking, important, or optional, and identify any existing Agent Bench function that should be reused but is missed here.

---

## 1. Executive decision

Build the FPGA factory as a **hybrid control system**:

- deterministic TypeScript owns lifecycle, scheduling, budgets, locks, state transitions, evidence gates, retry limits, promotion, persistence, and human pauses;
- models own bounded engineering judgments such as decomposition, architecture proposals, RTL changes, test generation, diagnosis, and review;
- tool results, not model confidence, decide whether a stage passes;
- an agent never grants itself unlimited retries, promotes its own unverified output, changes the goal contract, or marks the factory complete;
- a fresh replica is an isolated attempt, not a continuation of a confused chat;
- completion means that the configured acceptance contract has objective evidence.

The intended product is not an unrestricted swarm. It is a supervised production line with replaceable AI workers.

## 2. Desired user experience

The user supplies a large goal, for example:

> Implement a memory-to-stream and stream-to-memory DMA block with an AXI4-Lite control interface, AXI4 memory master, AXI4-Stream interfaces, interrupts, error handling, randomized backpressure verification, synthesis, and timing closure at 200 MHz.

The factory should:

1. turn the goal into a reviewable goal contract;
2. create a bounded execution plan from a trusted factory template;
3. run independent work on the two configured servers when safe;
4. keep every candidate and check isolated until promotion;
5. recover from weak or stuck local-model attempts using fresh sessions, alternate prompts, specialist diagnosis, and a different server/model;
6. provide a compact live explanation of what is complete, what is running, what failed, what was tried, and why the next action was selected;
7. optionally pause for architecture, promotion, hardware, or exhausted-recovery approval;
8. persist enough state to resume after an application restart;
9. finish only when all mandatory gates pass, or stop with an actionable blocker packet.

Optionally, the user may also provide a target completion time or a total time budget. The factory then treats time as a scheduling constraint: it allocates stage budgets, reports the critical path, reallocates unused time, and escalates work that is consuming its budget too quickly. A deadline never changes what “verified complete” means. If the goal cannot be completed safely in time, the factory reports the best verified state and the remaining work instead of claiming success.

## 3. What Agent Bench already provides

The implementation should extend these existing mechanisms:

| Existing mechanism | Reuse in the factory |
| --- | --- |
| `src/workflow.ts` | deterministic steps, dependencies, parallel groups, retry loops, conditional branches, per-step settings |
| `src/subagent.ts` | fresh-context specialist call and child trace |
| `src/escalate.ts` | reachability check and server/model escalation after failed check tools |
| `src/guard.ts` | repeated-call, repeated-cycle, maximum-call, and repeated-result protection |
| `src/run-store.ts` | atomic saved workflow state and interrupted-run detection |
| `src/try-both.ts` | two-server execution, worktree/source-copy isolation, candidate comparison, checkpointed promotion |
| `src/trace.ts` and trace readers | per-attempt model/tool evidence and timings |
| `src/fpga/evidence.ts` | verified-complete evidence presentation |
| workflow graph UI | stage, dependency, branch, attempt, and status visualization |
| approvals and YOLO/session settings | basis for human-intervention modes |
| project commands | deterministic simulation, lint, synthesis, timing, HLS, and board operations |
| project `AGENTS.md` and skills | durable constraints and focused local-model instructions |
| error library | short, confirmed hints following failed checks |
| workflow drafting | optional plan proposal, always reviewed before execution in early releases |

The factory must not fork these into parallel implementations without a demonstrated incompatibility.

## 4. Current gaps

The current product has useful pieces but not yet the complete factory contract:

- workflow retries do not express an ordered multi-attempt takeover policy as one first-class object;
- `ask_agent` is synchronous and returns only a short summary; it is not a persistent parallel child job;
- an agent may be prompted to request a verifier, but code does not guarantee that it does so;
- failed external command steps and failed check tools inside an agent have different escalation paths;
- Try on both is session-oriented and manually promoted rather than a reusable workflow attempt primitive;
- no persistent top-level goal contract determines factory completion;
- no single state object explains attempts, diagnoses, promotions, blockers, and remaining budgets;
- parallel workflow steps need stronger artifact ownership and resource locks for long FPGA builds;
- the current run store records workflow progress but not the complete supervisor decision history needed for robust resume;
- no explicit unattended/checkpointed/approval-required factory mode exists;
- no policy distinguishes recoverable engineering failure from infrastructure failure, invalid evidence, unsafe action, or missing user authority;
- no stable candidate manifest proves which files and evidence were promoted.

## 5. Non-goals for the first release

- An unbounded, self-replicating agent swarm.
- Letting a model invent arbitrary shell commands and run them unattended.
- Automatically changing requirements to make checks pass.
- Treating a generated testbench as an unquestioned oracle.
- Concurrent edits to the same working directory.
- Automatic programming of physical hardware without an explicit project policy.
- Automatic merging, pushing, deployment, or destructive cleanup.
- Claiming formal, CDC, timing, or hardware verification when the corresponding tools were not run.
- Supporting every FPGA vendor in the first implementation; the reference path remains AMD/Xilinx and the current local toolchain.
- Guaranteeing that an underspecified design can be completed without human decisions.

## 6. Local-model limitations and required mitigations

Local models are the central constraint, not an edge case. Each limitation below needs a deterministic mitigation.

| Local-model failure mode | Observable symptom | Required mitigation |
| --- | --- | --- |
| Limited context window | forgets early requirements, ports, or earlier failures | goal contract and artifact manifests are re-injected; compact failure packets; no dependence on full chat history |
| Context pollution | repeats a wrong hypothesis after several repairs | fresh replica with a clean session; only validated facts and bounded prior-attempt summaries are passed |
| Weak long-horizon planning | skips integration, verification, or reporting stages | template-owned stage graph; model may propose tasks but cannot remove mandatory gates |
| Instruction loss | edits protected testbench, changes module name, ignores file scope | filesystem protection plus per-attempt allowlist; reject out-of-scope diff before promotion |
| Malformed tool syntax | tool call is absent, truncated, or unparsable | current protocol recovery; bounded re-prompt; classify repeated malformed calls as worker failure and replace the attempt |
| Premature completion | says “done” without running checks | agent text never completes a stage; only evidence gates can pass it |
| Large-file generation failure | truncated file, duplicate module, missing `endmodule`, partial Tcl | prefer skeletons and structured edits; write-size checks; parse/compile immediately; chunk by module rather than arbitrary text slices |
| Destructive whole-file rewrite | removes unrelated logic or comments | candidate isolation; diff-size guard; interface/structural comparison; checkpointed promotion |
| Patch-placement errors | duplicate declarations, code inserted in wrong scope | AST or lightweight structural checks where available; compile after edit; bounded full-file reread before retry |
| Testbench hallucination | wrong expected values or tests implementation instead of spec | independent testbench and verifier roles; protected design/test ownership; mutation or negative-control checks; requirements-to-check matrix |
| Overfitting to its own testbench | design and test share the same misunderstanding | separate sessions and preferably separate models; independent reference model or assertions; final hidden/regression gates |
| Numeric mistakes | width, signedness, scaling, saturation, rounding errors | calculator tools, fixed-point skill, explicit formats, golden model, boundary vectors, lint/synthesis warnings as gates |
| Protocol mistakes | AXI VALID/READY, TLAST, bursts, reset, outstanding transaction errors | protocol assertions/VIP where available; directed and randomized backpressure; dedicated interface specialist |
| Poor log comprehension | reacts to the last warning instead of the first causal error | log digest, first-error extraction, bounded evidence packets, full log retained by path |
| Repetitive repair loop | makes the same edit or reruns the same check | `LoopGuard`, diff fingerprinting, hypothesis history, forced strategy change, fresh replica, maximum attempts |
| Random regressions | fixes one case while breaking another | original reproduction plus complete regression suite after every promoted repair |
| Hallucinated IP or Tcl | invents Vivado properties, part names, or commands | IP lookup tools, supported-tool matrix, generated Tcl validation, tool execution in an isolated candidate |
| Server overload or model unload | timeouts, `/models` mismatch, stalled decode | health probes, leases, heartbeat, infrastructure retry distinct from engineering retry, alternate server |
| Slow decoding | a small task consumes the entire stage budget | step-specific model choice, capped turns, short prompts, deterministic tools, early stop after sufficient evidence |
| Non-determinism | identical attempts give inconsistent results | record model/server/settings/seed where supported; require tool evidence; measure repeated-run stability |
| Confidence without calibration | persuasive but incorrect diagnosis | diagnoses are hypotheses until a discriminating check confirms them |
| Shared-workspace race | two agents overwrite the same file | worktree/copy isolation for candidates; resource and artifact locks; explicit promotion |
| Compaction loss | summary omits a constraint or unresolved issue | structured state fields are never replaced by prose compaction; validate required fields on resume |
| Inability to ask a good question | continues guessing despite ambiguity | ambiguity detector based on goal-contract gaps; human question card with choices and impact |

## 7. Control-plane architecture

### 7.1 Factory supervisor

The supervisor is TypeScript code built next to the current workflow runner. It owns:

- the immutable goal-contract version used by the run;
- stage graph and mandatory gates;
- ready/running/waiting/blocked/pass/fail/cancelled transitions;
- server leases and toolchain resource locks;
- attempt creation and isolation;
- budgets and retry counters;
- failure classification;
- takeover strategy selection;
- candidate validation and promotion;
- human-intervention policy;
- persistence, resume, and audit events;
- final completion calculation.

The supervisor may ask a planning model for a proposal, but it validates the proposal against a template and policy before using it.

### 7.2 Workers

A worker is an ephemeral execution of an existing agent definition with:

- one bounded objective;
- an explicit artifact allowlist and protect list;
- one server/model/settings selection;
- one clean context;
- one deadline and tool-call budget;
- a structured input packet;
- an isolated workspace when it can write;
- a trace and candidate manifest;
- a structured outcome.

Workers do not own retries or promotion.

### 7.3 Leads and nested delegation

Logical lead roles are useful, but nested agents must still be visible to the supervisor. A lead may propose or request subtasks; code decides whether to start them. This prevents an invisible tree from consuming unlimited resources.

First release:

- represent lead/subtask relationships in the factory graph;
- let the supervisor start all actual worker jobs;
- keep existing `ask_agent` for small synchronous advice calls.

Later release:

- add persistent child jobs with job IDs, budgets, cancellation, parallel scheduling, and parent/child trace links;
- limit tree depth and total live workers;
- prohibit a child from widening permissions beyond its parent.

### 7.4 Evidence gates

Every mandatory stage ends at a deterministic gate. Examples:

- source parses and compiles;
- a reproduction fails before a debugging edit;
- simulation prints an unambiguous pass result and exits zero;
- lint has no configured fatal findings;
- assertions and randomized tests pass;
- synthesis completes and required primitives are not optimized away;
- timing is met at the declared clock goal with a fresh report;
- CDC/reset checks meet the configured threshold;
- resource utilization stays inside the goal contract;
- the evidence report is fresh relative to the promoted source hash.

## 8. FPGA factory roles

Roles are separate agent definitions or constrained modes of an agent. The initial set should remain small.

| Role | Responsibility | May write | Must not write | Typical tools |
| --- | --- | --- | --- | --- |
| Goal analyst | normalize requirements, identify missing decisions | goal-contract draft only | RTL, tests | read, project inspection, question proposal |
| Architect | interfaces, clock/reset domains, blocks, dataflow, error behavior | architecture artifact | RTL/testbench | read, calculators, IP lookup |
| RTL implementer | implement one owned component | assigned RTL files | independent tests, goal contract | read/write, compile, lint, calculators |
| Integration agent | connect validated components | integration RTL/BD/Tcl | component internals unless assigned | read/write, IP tools, compile |
| Testbench author | derive checks from requirements | isolated testbench/assertion files | design RTL | skeleton/check tools, simulator |
| Verification reviewer | audit requirement coverage and diagnose failures | diagnosis/coverage artifact | design and tests by default | read, simulate, waveform, golden comparison |
| Repair agent | perform a bounded repair from a failure packet | explicitly assigned file set | goal/test oracle unless authorized | read/write, targeted checks |
| Synthesis/timing agent | interpret reports and propose constrained fixes | constraints or owned implementation files | requirements/tests | Vivado commands, timing tools, report digest |
| Independent final reviewer | find unsupported claims and missing evidence | review artifact only | project sources | read, evidence inspection, bounded checks |
| Human | resolve ambiguity, authority, risk, or exhausted recovery | approved scope | anything not explicitly approved | question/approval UI |

Avoid creating separate roles whose only difference is prompt wording. Add a role only when it needs different permissions, evidence, tools, or independence.

## 9. Goal contract

Long autonomous work requires a versioned goal contract. For a DMA reference project it should contain:

- top-level module and deliverable paths;
- supported transfer directions;
- AXI protocol variants, data/address widths, burst limits, alignment rules, and outstanding transaction policy;
- AXI-Stream widths, TLAST/TKEEP expectations, backpressure requirements, and packet/error behavior;
- control/status register map and interrupt semantics;
- clock and reset domains;
- CDC assumptions;
- buffer sizes and throughput/latency targets;
- error detection and recovery behavior;
- target device/board/tool version;
- target clocks and timing margins;
- resource limits, if any;
- required simulation, assertion, lint, synthesis, timing, and hardware gates;
- files that may be generated or changed;
- non-goals;
- human-approval points;
- acceptance rule for partial or unavailable tools.

The factory must pause if a missing decision materially changes architecture. It may choose harmless implementation details only when the contract permits that freedom.

## 10. Factory lifecycle

1. **Intake** — load project profile, commands, notes, agents, servers, and tool availability.
2. **Contract** — create or validate the goal contract; ask bounded questions if required.
3. **Plan** — instantiate a trusted FPGA template and bind artifacts, roles, servers, and gates.
4. **Preflight** — verify model availability, toolchain availability, disk space, licences, workspace cleanliness policy, and command safety.
5. **Execute** — start ready stages under concurrency and resource limits.
6. **Check** — run stage gates and record normalized evidence.
7. **Recover** — classify a failure and apply the next permitted takeover strategy.
8. **Promote** — validate and atomically copy the selected candidate into the canonical workspace with a checkpoint.
9. **Regress** — rerun all affected prior gates after promotion.
10. **Review** — independent final audit of requirements, artifacts, and evidence freshness.
11. **Complete** — code computes completion; model produces only the explanatory report.
12. **Resume** — after interruption, reconcile saved state with live files and tools before continuing.

## 11. Failure taxonomy

Failures must be classified before retrying.

| Class | Examples | Default response |
| --- | --- | --- |
| Worker protocol | malformed tool call, empty response, truncation | one protocol recovery, then fresh replica |
| Worker reasoning | incorrect edit, wrong diagnosis, ignored constraint | targeted feedback, then clean replica or alternate model |
| Artifact invalid | syntax error, missing file, out-of-scope diff | reject candidate; retry without promotion |
| Verification failure | mismatch, assertion, timeout caused by design | failure packet to repair/diagnostic path |
| Test oracle suspect | impossible expectation, disagreement with contract | independent verifier; do not “fix” RTL until oracle decision |
| Toolchain | compile/synthesis command failure due to inputs | engineering repair path |
| Infrastructure | server unreachable, model unloaded, licence unavailable, disk full | bounded infrastructure retry or alternate server; do not count as engineering attempt |
| Resource contention | server busy, Vivado lock, memory pressure | queue with backoff and lease timeout |
| Ambiguous requirement | incompatible interpretations | human question unless contract specifies a default |
| Unsafe/unauthorized | hardware programming, external write, destructive command | mandatory human approval or refusal |
| Budget exhausted | attempts/time/tool calls consumed | compact blocker report and human intervention or safe stop |
| Supervisor defect | inconsistent state, impossible transition, corrupt manifest | fail closed; preserve state; require developer intervention |

Classification may use a model suggestion, but code should decide from structured signals whenever possible.

## 12. Takeover policy

### 12.1 Ordered strategies

A stage has an explicit strategy ladder, for example:

1. same worker, one focused correction if the failure is new and actionable;
2. fresh replica on the same server/model with a compact failure packet;
3. diagnostic-only specialist that cannot edit files;
4. fresh repair worker using the diagnosis;
5. alternate server/model replica;
6. two isolated candidates in parallel, followed by deterministic checks and independent selection;
7. human question or safe stop.

The ladder is data, not hidden prompt behavior.

### 12.2 Attempt fingerprints

Record for every attempt:

- input goal-contract hash;
- parent artifact hash;
- agent, prompt/skill versions, server, model, and relevant generation settings;
- allowed/protected files;
- tool calls and results;
- produced diff hash;
- failure class and normalized failure signature;
- diagnosis/hypothesis;
- evidence produced;
- elapsed time and token estimate;
- termination reason.

Do not run an identical strategy again against an identical state unless the policy explicitly permits a nondeterminism probe.

### 12.3 Engineering versus infrastructure budgets

Keep separate counters:

- engineering attempts;
- protocol-recovery attempts;
- infrastructure retries;
- alternate-server takeovers;
- diagnostic calls;
- candidate branches;
- wall-clock deadline;
- total model-call/tool-call budget.

A server outage must not consume all design-repair attempts, and a broken design must not trigger infinite infrastructure retries.

## 13. Replica semantics and isolation

### 13.1 Fresh means fresh

A replica receives no raw previous conversation. It receives only:

- role instructions and skills;
- goal-contract subset relevant to the task;
- current promoted artifacts;
- current failure packet;
- bounded summaries of rejected attempts;
- an explicit request to try a materially different hypothesis where appropriate.

### 13.2 Workspace isolation

Any writing replica runs in an isolated candidate workspace:

- clean Git repository: temporary worktree from the current promoted commit/checkpoint;
- dirty/non-Git project: bounded source copy using the existing Try on both rules;
- read-only diagnostic worker: canonical workspace may be mounted/read directly if tools are safe.

Never run two writers in the same directory. Never allow two candidates to share Vivado output directories.

### 13.3 Candidate promotion

Promotion requires:

1. candidate process finished;
2. output manifest is valid;
3. diff touches only allowed paths;
4. mandatory local candidate checks pass;
5. candidate is compared with alternatives if the policy requested replicas;
6. a deterministic or independent selection gate chooses it;
7. canonical workspace has not changed since candidate base hash;
8. checkpoint is created;
9. files are copied atomically where possible;
10. affected canonical gates are rerun;
11. promotion and evidence hashes are saved.

If canonical files changed, rebase/recreate the candidate rather than overwriting.

## 14. Two-server scheduler

Treat each server as a capacity-limited resource.

### 14.1 Server profile

Persist or derive:

- server name and endpoint;
- loaded model and context size;
- expected strengths: planning, RTL, verification, long context, speed;
- maximum concurrent workers, initially one;
- health and last successful probe;
- tool-call compatibility;
- measured latency/decode rate;
- optional cost/privacy classification;
- model-specific prompt quirks.

### 14.2 Scheduling rules

- Never schedule two workers to a server declared single-capacity.
- Prefer separate servers for genuinely independent candidate or review work.
- Do not parallelize stages that write the same artifact family.
- Reserve the stronger model for architecture, diagnosis, selection, or exhausted-repair paths unless measurement shows otherwise.
- Schedule deterministic commands independently of model availability, subject to CPU/RAM/licence locks.
- Give Vivado implementation, simulator, and hardware access named resource locks.
- A worker waiting for a resource should not consume its execution deadline.
- Health-check before takeover and again after a transport failure.

### 14.3 Model selection

Model choice should be policy-driven and measured. Avoid hard-coding “large equals correct.” Keep per-role evaluation results and allow project overrides.

### 14.4 Optional deadline-aware mode

Time management is an optional side policy. The same factory workflow must work with no deadline at all. At run creation, the user may select:

- **No deadline:** use normal stage and recovery limits; optimize for correctness within configured safety budgets.
- **Target time:** try to finish by a requested date/time or duration, but continue afterward if the user policy permits.
- **Hard stop:** stop starting new work at the deadline, safely finish or cancel active operations according to their tool policy, persist state, and report what is verified and what remains.
- **Checkpoint deadline:** aim to reach a named milestone, such as “simulation passing by 17:00,” while later stages retain their ordinary budgets.

The UI and saved run must distinguish target time from hard stop. A target is an optimization signal; a hard stop is an execution boundary.

### 14.5 Time-budget plan

At planning time, the supervisor creates a visible allocation rather than giving every agent the entire remaining duration. For example, a six-hour DMA run might initially reserve:

| Work family | Initial share | Purpose |
| --- | ---: | --- |
| Contract and architecture | 10% | remove ambiguity before expensive work |
| RTL and integration | 30% | component implementation and compile gates |
| Verification | 30% | independent tests, randomized regression, diagnosis |
| Synthesis and timing | 20% | implementation and bounded timing repair |
| Final regression/review reserve | 10% | protect completion evidence from earlier overruns |

These are policy defaults, not fixed product constants. The plan should support minimum guarantees, maximum shares, and a protected verification/final-review reserve. Unused time returns to a common reserve.

Each stage receives:

- estimated duration and confidence range;
- soft budget, after which replanning or escalation is considered;
- hard stage limit, after which the current strategy is stopped;
- minimum useful slice so an agent is not started without enough time to produce evidence;
- recovery reserve;
- required completion deadline, if it lies on the critical path.

### 14.6 Estimation and critical-path tracking

Initial estimates come from recorded Agent Bench history for the same server, model, role, tool, and similar project size. When no history exists, use conservative configured defaults and label confidence as low. Do not ask a model to invent authoritative durations.

During execution, recompute:

- elapsed versus planned time for every stage and attempt;
- queue time separately from active model/tool time;
- predicted finish range;
- critical path through dependencies;
- remaining recovery and verification reserve;
- server and tool utilization;
- probability of meeting the target based on measured progress, reported as an estimate rather than a guarantee.

Compilation, simulation, synthesis, implementation, and hardware runs need separate historical distributions because their duration does not scale like model work.

### 14.7 Time-triggered actions

Time pressure can select among already-authorized strategies but cannot bypass mandatory evidence. Example policy:

1. at 50% of a stage soft budget with no artifact or useful evidence, request a progress checkpoint from the worker;
2. at 75%, stop optional exploration and ask for the smallest checkable deliverable;
3. at 100%, classify the attempt as time-exhausted and start the next takeover strategy;
4. if the stage is on the critical path, prefer an idle alternate server or a faster measured model;
5. if independent work is available, fill otherwise idle server capacity without creating file conflicts;
6. if the completion target is at risk, reallocate uncommitted reserve from non-critical optional work;
7. preserve the minimum verification and final-review reserve;
8. when no safe schedule remains, ask the human to extend time, reduce explicitly optional scope, accept a partial verified milestone, or stop.

A timeout is not automatically evidence that a different model will help. The takeover decision should consider whether the bottleneck is model decoding, tool runtime, licence wait, resource contention, an oversized task, or repeated engineering failure.

### 14.8 Replanning rules

The supervisor may automatically:

- split an oversized stage into smaller artifact-owned tasks;
- move a ready task to an idle compatible server;
- switch to a faster model for routine bounded work;
- switch to a stronger model when repeated failures, not raw speed, dominate;
- run independent verification preparations in parallel;
- postpone explicitly optional reports or experiments;
- consume unused stage allocation from the common reserve.

The supervisor must not automatically:

- remove a mandatory acceptance gate;
- weaken a test expectation;
- redefine the goal contract;
- skip regression after promotion;
- treat a timed-out tool as passing;
- cancel a non-interruptible FPGA tool in a way that may corrupt the project;
- sacrifice all verification time to extend implementation.

### 14.9 Deadline result

When time expires, the run ends or pauses with one of these explicit outcomes:

- **verified complete:** every mandatory gate passed before the deadline;
- **verified milestone:** a named intermediate milestone passed, later stages remain;
- **partial, resumable:** promoted artifacts and fresh evidence are saved, but completion gates remain;
- **blocked:** progress requires a user decision, unavailable tool/licence/hardware, or new authority;
- **failed safely:** recovery was exhausted or no safe action remained.

The deadline report includes time spent by stage, model, server, tool, queue, retries, and human waiting; the largest overruns; escalations triggered by time; remaining critical-path estimate; and a recommended next allocation.

## 15. Compact worker input and output

### 15.1 Failure packet

```json
{
  "factoryRunId": "dma-20261205-001",
  "stageId": "verify-s2mm",
  "attempt": 3,
  "goalContract": {
    "version": 2,
    "relevantRequirements": ["DMA-S2MM-04", "AXIS-07", "RESET-02"]
  },
  "artifacts": [
    { "path": "rtl/s2mm.sv", "sha256": "...", "role": "design" },
    { "path": "tb/tb_s2mm.sv", "sha256": "...", "role": "test" }
  ],
  "failure": {
    "class": "verification",
    "signature": "axis-tlast-after-backpressure",
    "command": "project:sim_s2mm",
    "exitCode": 1,
    "firstMismatch": "cycle 418: expected TLAST=1, got 0",
    "logPath": ".agentbench/logs/...",
    "waveWindow": "390..425"
  },
  "priorAttempts": [
    { "hypothesis": "burst counter off by one", "result": "same signature" },
    { "hypothesis": "skid buffer drops final beat metadata", "result": "mismatch moved to cycle 418" }
  ],
  "permissions": {
    "write": ["rtl/s2mm.sv"],
    "protect": ["tb/tb_s2mm.sv", "spec/**"]
  },
  "requiredExitEvidence": ["compile", "sim_s2mm"]
}
```

### 15.2 Structured worker outcome

```json
{
  "status": "candidate_ready",
  "summary": "Preserved TLAST through the output skid buffer.",
  "hypothesis": "Metadata was not latched with the stalled final beat.",
  "changedFiles": ["rtl/s2mm.sv"],
  "checks": [
    { "name": "compile", "status": "pass", "evidence": "..." },
    { "name": "sim_s2mm", "status": "pass", "evidence": "..." }
  ],
  "remainingRisks": ["full MM2S+S2MM regression not run in candidate workspace"]
}
```

The parser must tolerate missing optional model-authored fields, but the supervisor creates authoritative file and check records itself.

## 16. Live compact factory view

The supervisor maintains structured state and renders a concise explanation:

```text
Goal: AXI DMA loopback
Mode: autonomous
Overall: recovering verification stage

Passed: contract, architecture, register block, MM2S RTL, compile
Running: S2MM repair attempt 3 — Server B / verification model
Waiting: combined regression, synthesis, timing, final review

Failure: TLAST missing after randomized backpressure at cycle 418
Tried: burst-counter fix; skid-buffer metadata fix
Why takeover: same failure family survived two engineering attempts
Next: fresh alternate-model repair, then full regression
Human needed: no
Budgets: 3/6 engineering attempts, 41/180 minutes
Target: 17:00; predicted finish: 16:35–17:20; critical path: S2MM → regression → timing
```

This view must be derived from state, not generated from memory. A model may improve prose only after the facts are assembled.

## 17. Human-intervention policy

Expose three modes at factory-run creation.

### 17.1 Autonomous

- automatically run safe project commands and isolated file edits;
- automatically retry and switch configured local servers/models;
- pause for missing authority, dangerous/destructive action, goal-contract change, hardware programming if not pre-authorized, or exhausted recovery.

### 17.2 Checkpointed

Autonomous behavior plus pauses at configured gates such as:

- goal contract;
- architecture selection;
- candidate promotion after parallel alternatives;
- synthesis/implementation entry;
- hardware programming;
- final completion.

### 17.3 Approval-required

- preserve current ask-first behavior for edits and commands;
- allow planning and read-only analysis without approval;
- show grouped approvals where safe so long workflows remain usable.

### 17.4 Human question contract

A question contains:

- the decision required;
- why the factory cannot safely choose;
- two or three concrete options;
- effect on architecture, schedule, and verification;
- recommended option when justified;
- what continues after the answer.

The run remains persistently waiting and can resume after restart.

### 17.5 Assumption-aware human escalation

The factory keeps a structured assumption ledger. An agent may make a minor reversible assumption only when the goal contract permits implementation freedom. It must not silently make a material assumption about interfaces, protocol behavior, clocking, reset, register semantics, safety, performance, verification, target hardware, or acceptance criteria.

Each recorded assumption contains:

- the unknown or ambiguity;
- the chosen temporary interpretation;
- confidence and supporting evidence;
- affected requirements, artifacts, and stages;
- cost of being wrong;
- whether the decision is reversible;
- whether user confirmation is required;
- expiry condition, such as “must be resolved before architecture promotion.”

The supervisor asks the human when:

- a material requirement has two or more plausible interpretations;
- an assumption would change an external interface or acceptance result;
- agents disagree about the specification or correct oracle;
- the implementation and testbench appear to share the same unsupported assumption;
- a worker accumulates more unresolved assumptions than the configured assumption budget;
- confidence falls below the configured threshold for a high-impact decision;
- the same failure survives the permitted independent diagnoses;
- a proposed fix requires weakening a test, changing the goal, or expanding scope;
- available evidence is contradictory or stale;
- the supervisor cannot distinguish a design defect from a testbench/specification defect;
- time pressure would require dropping optional scope or changing the requested milestone;
- continuing would consume substantial time while the next action remains speculative.

The question should arrive before further speculative edits. While waiting, independent work that does not depend on the answer may continue if the run mode permits it. Dependent stages remain blocked with status `waiting_for_human`.

Default policy:

- harmless, local, reversible implementation detail: record and continue;
- medium-impact assumption: record, continue only to the next non-destructive checkpoint, and request confirmation;
- high-impact or acceptance-affecting assumption: pause the dependent path immediately and ask;
- repeated failure with no discriminating next check: ask rather than starting another near-identical replica.

The compact status view includes the assumption count, highest unresolved impact, and the exact decision currently blocking progress.

## 18. Proposed workflow-schema extension

> Superseded by section 39, the one build specification. Kept for background and reasons.

Add fields compatibly; existing workflows remain valid.

```json
{
  "id": "fpga-factory-dma",
  "name": "FPGA factory: DMA",
  "factory": {
    "version": 1,
    "mode": "checkpointed",
    "goalContract": "factory/goal.json",
    "maxWallMinutes": 720,
    "maxActiveWorkers": 2,
    "timePolicy": {
      "mode": "target",
      "targetAt": "2026-12-05T17:00:00+09:00",
      "hardStopAt": null,
      "protectedReservePercent": 10,
      "minimumVerificationPercent": 25,
      "onUnreachable": "ask_human"
    },
    "assumptionPolicy": {
      "maxUnresolved": 3,
      "pauseOnHighImpact": true,
      "askOnAgentDisagreement": true,
      "askWhenNoDiscriminatingCheck": true
    },
    "resources": {
      "server-a": 1,
      "server-b": 1,
      "vivado": 1,
      "hardware": 1
    },
    "completionGates": [
      "requirements-coverage",
      "regression",
      "synthesis",
      "timing",
      "final-review"
    ]
  },
  "steps": [
    {
      "id": "s2mm-rtl",
      "type": "agent",
      "agent": "fpga",
      "server": "server-a",
      "isolation": "candidate",
      "owns": ["rtl/s2mm.sv"],
      "protect": ["tb/**", "spec/**"],
      "gate": ["compile_s2mm", "lint_s2mm"],
      "takeover": {
        "maxEngineeringAttempts": 4,
        "strategies": [
          { "kind": "focused_retry", "count": 1 },
          { "kind": "fresh_replica", "server": "server-a", "count": 1 },
          { "kind": "diagnose", "agent": "verifier", "server": "server-b" },
          { "kind": "fresh_replica", "server": "server-b", "count": 1 }
        ],
        "exhausted": "ask_human"
      }
    }
  ]
}
```

Schema decisions to validate before implementation:

- whether gates remain separate command steps or can be referenced by name;
- whether takeover belongs on a step or in reusable named policies;
- whether artifact ownership uses paths, globs, or declared artifacts;
- whether `retry` is translated into a simple takeover policy internally;
- whether factory state is a new run type or an extension of `WorkflowRunState`;
- whether candidate isolation is opt-in per step or mandatory for all writing factory steps.
- whether time allocation is stored as percentages, absolute durations, or both after planning;
- whether historical duration estimates live in the evaluation store or a separate local scheduler profile.
- whether the assumption ledger belongs in the goal contract, factory run state, or both with different lifetimes.

Prefer named reusable policies after the first working slice proves the fields.

## 19. Persistent state and resume

### 19.1 Saved state

Add a versioned factory record under the existing workflow run directory or a compatible factory-run directory:

- run ID, workflow snapshot, goal-contract snapshot and hashes;
- mode and policy snapshot;
- stage states and dependency decisions;
- attempts, child jobs, server/model selections, budgets, and failure classes;
- candidate workspace locations and base hashes;
- artifact manifests and promotions;
- evidence records and freshness hashes;
- resource leases;
- pending question/approval;
- assumption ledger, affected dependencies, impact, confirmation state, and expiry checkpoint;
- supervisor decision log;
- started/updated/ended timestamps.

Use the current atomic-write pattern. Never rely on trace replay as the only state reconstruction method.

### 19.2 Resume reconciliation

On startup:

1. load and schema-validate saved state;
2. mark formerly running workers as interrupted;
3. probe candidate directories and trace completion;
4. release stale server/tool leases;
5. hash canonical artifacts and compare with the saved promoted manifest;
6. invalidate stale evidence if inputs changed;
7. classify interrupted attempts as resumable, retryable, or requiring review;
8. restore pending human question;
9. show the reconciliation result before automatic continuation unless autonomous resume is explicitly enabled.

Never silently rerun a hardware or destructive step after restart.

## 20. Artifact and evidence model

Represent artifacts explicitly:

```ts
interface FactoryArtifact {
  id: string;
  kind: "requirement" | "architecture" | "rtl" | "testbench" | "constraint" | "script" | "report" | "bitstream" | "software";
  path: string;
  sha256: string;
  producerStage: string;
  producerAttempt: string;
  promoted: boolean;
  createdAt: string;
}
```

Evidence should identify:

- gate and verdict;
- exact command/tool version;
- input artifact hashes;
- output report/log paths and hashes;
- start/end time;
- whether the evidence is public, hidden, hardware, or inferred;
- freshness state;
- reason for skip or unavailability.

A gate becomes stale when any declared input changes.

## 21. Example task: a DMA (kind B, section 33)

The DMA workflow is one example of a kind B task (build a new design, section 33), used to show how such a task splits into stages and gates. It is not the target the factory is built for.

### 21.1 Suggested stages

1. intake and goal-contract validation;
2. architecture proposal and independent review;
3. interface/package definitions;
4. AXI-Lite register block;
5. MM2S control and datapath;
6. S2MM control and datapath;
7. buffering/skid/FIFO components;
8. interrupt and error handling;
9. integration;
10. independent testbench/assertion generation;
11. unit regressions in parallel where artifacts are independent;
12. combined randomized backpressure regression;
13. reset/error/recovery regression;
14. lint and CDC/reset checks;
15. synthesis and structural checks;
16. timing analysis and bounded repair loop;
17. optional hardware loopback/software driver stage;
18. independent final requirements/evidence review;
19. completion report.

### 21.2 Required DMA verification families

- zero-, one-, minimum-, maximum-, and unaligned-length policy cases;
- burst boundary and 4 KiB boundary behavior where applicable;
- READY/VALID stalls on every channel;
- TLAST/TKEEP behavior;
- reset during idle and, if specified, active transfer;
- response errors and recovery;
- register read/write and interrupt clear semantics;
- FIFO full/empty and simultaneous push/pop;
- address and byte-count rollover;
- multiple consecutive descriptors/transfers if supported;
- randomized backpressure with reproducible seeds;
- assertions for handshake stability and no data loss/duplication;
- scoreboard against a software reference model;
- throughput check under no-stall conditions.

### 21.3 Oracle independence

Do not let the RTL implementer write the only expected-value logic. The reference model, assertions, or hidden regression must be owned independently.

## 22. UI plan

Extend the existing workflow graph rather than introducing a separate application surface initially.

### 22.1 Factory header

- goal and contract version;
- mode;
- overall status;
- elapsed time and budgets;
- running server/model assignments;
- Pause, Resume, Stop, and Ask for help controls.

### 22.2 Stage card

- owner role and artifact scope;
- gate status;
- active attempt;
- attempt history with server/model and termination reason;
- takeover reason and next strategy;
- evidence links;
- candidate diff and promotion state;
- human question when waiting.

### 22.3 Compact status panel

Show Passed, Running, Waiting, Failure, Tried, Why takeover, Next, Human needed, and Budgets. Provide a detailed trace link rather than dumping raw logs.

### 22.4 Candidate comparison

Reuse the Try on both diff presentation where possible, adding:

- gate results side by side;
- artifact manifest comparison;
- reviewer decision and rationale;
- automatic selection indicator;
- explicit promotion button in checkpointed mode.

## 23. Safety and permissions

- Factory mode never broadens tool permissions from agent/project policy.
- Candidate workers write only inside their isolated workspace.
- Promotion validates paths with existing workspace containment functions.
- Project commands retain current approval and safety classification.
- Remote host commands use existing host safety checks.
- Credentials never enter prompts, traces, failure packets, or candidate manifests.
- Hardware programming, reboot, power, PCI reset, destructive cleanup, branch changes, push, and deployment require explicit policy or approval.
- The supervisor fails closed on unknown step type, corrupt state, schema mismatch, unsafe path, or inconsistent promotion base.
- A model cannot edit the saved supervisor state directly.

## 24. Implementation plan

> Superseded by section 39, the one build specification. Kept for background and reasons.

### Phase 0 — Baseline and contracts

**Goal:** freeze current behavior and measure the problems the factory must solve.

Work:

- add fault fixtures for stuck agent, malformed tool call, repeated bad edit, server unavailable, model unloaded, command timeout, suspect testbench, dirty canonical workspace, interrupted run, and stale evidence;
- record current behavior of workflow retry, escalation, subagent traces, Try on both, and run resume;
- define `GoalContract`, `FailurePacket`, `AttemptOutcome`, `ArtifactManifest`, and `GateEvidence` schemas without changing runtime;
- choose one small DMA-like fixture and one medium integration fixture;
- define local-model acceptance models and server profiles.

Gate:

- existing tests remain green;
- fixtures reproduce expected current limitations;
- schemas and state transitions pass design review.

### Phase 1 — Factory workflow using existing primitives

**Goal:** prove the workflow shape before adding a new engine feature.

Work:

- add `workflows/fpga-factory-dma.json` using existing agent, command, retry, `onFail`, dependency, parallel, protect, pause, per-step server, and escalation fields;
- add minimal architect/integration/final-review agent definitions only if existing agents cannot be safely constrained;
- create project-command gates for the reference fixture;
- create a structured Markdown/JSON progress artifact through ordinary steps;
- keep promotion manual or sequential in this phase.

Gate:

- workflow completes a small fixture;
- injected RTL and testbench failures route to the intended existing retry path;
- the run stops at bounded limits;
- no new orchestration code exists yet.

### Phase 2 — Supervisor state and takeover policy

**Goal:** unify recovery behavior deterministically.

Work:

- add versioned factory fields and validation to shared workflow types;
- implement failure classification and separate budgets;
- implement the structured assumption ledger, impact levels, assumption budget, and `waiting_for_human` transition;
- implement ordered takeover strategies;
- implement optional run/stage time budgets, protected verification reserve, critical-path calculation, and time-triggered strategy changes;
- record queue, model, tool, approval-wait, and active-work time separately so scheduling decisions use the actual bottleneck;
- map legacy `retry`, `onFail`, and `escalate` behavior into compatible internal events rather than replacing them;
- persist attempt and supervisor-decision state atomically;
- derive compact status from state;
- add feature flag, off by default.

Likely files:

- `src/shared/api.ts` or a focused `src/shared/factory.ts`;
- `src/workflow.ts` with carefully bounded integration points;
- new `src/factory/` modules for policy, state, classification, and status;
- `src/run-store.ts` or a small companion store;
- tests beside each module.

Gate:

- deterministic tests cover every transition;
- assumption tests cover low-impact continuation, high-impact pause, agent disagreement, contradictory evidence, expiry checkpoints, and answer-driven resume;
- virtual-clock tests cover target deadlines, hard stops, reserve protection, overruns, and replanning;
- restart reconciliation passes;
- current non-factory workflows serialize and run unchanged.

### Phase 3 — Isolated replicas and promotion

**Goal:** allow safe fresh attempts and two-server candidates.

Work:

- extract reusable candidate-workspace functions from `src/try-both.ts` without breaking Try on both;
- create candidate base manifest and canonical hash check;
- start fresh agent runs in isolated candidates;
- collect diffs, artifact manifests, and gate evidence;
- implement policy-based selection and checkpointed promotion;
- retain rejected candidate metadata while cleaning large build outputs according to policy;
- add candidate resource cleanup and crash recovery.

Gate:

- two writers never touch the canonical workspace or each other;
- stale-base promotion is refused;
- selected candidate promotion is checkpointed and regression-tested;
- interruption leaves recoverable state and no active worktree leak.

### Phase 4 — Persistent child jobs and bounded parallelism

**Goal:** support lead agents requesting visible subwork without hidden swarms.

Work:

- introduce job IDs and parent/child relationships;
- let a model propose child jobs through a schema-constrained tool;
- validate role, task, permissions, budget, and dependencies in code;
- schedule accepted jobs across the two servers;
- implement cancellation, heartbeat, timeout, and result collection;
- cap depth, total jobs, live jobs, and per-parent children;
- preserve existing synchronous `ask_agent` for small advice calls.

Gate:

- parallel independent jobs run on separate servers;
- same-server capacity is respected;
- child permissions cannot exceed parent policy;
- runaway child creation is impossible in tests.

### Phase 5 — Human modes and UI

**Goal:** make long runs understandable and steerable.

Work:

- implement autonomous, checkpointed, and approval-required modes;
- add persistent question/approval state;
- show unresolved assumptions, their impact, affected stages, and the decision needed from the human;
- extend workflow cards and graph with attempts, takeover, candidate, and evidence state;
- add compact factory status panel;
- add pause/resume/stop and “request human now” controls;
- show recovery budgets and reasons;
- show target/hard-stop time, stage allocation, predicted finish range, critical path, reserve, and time-driven escalation reason;
- let the user extend the target, change a soft stage allocation, or convert a target into a hard stop without restarting the run;
- support resume reconciliation UI.

Gate:

- all three modes pass UI and API tests;
- a waiting human question survives restart;
- no raw model claim is presented as a verified pass.

### Phase 6 — Reference tasks (see 33.8; the DMA below is one example)

**Goal:** demonstrate meaningful end-to-end FPGA work.

Work:

- finalize DMA goal-contract template;
- add component ownership and staged integration;
- add independent verification assets and reproducible random tests;
- add synthesis/timing gates with fresh-report checks;
- add injected defect suite spanning RTL, testbench, toolchain, and infrastructure failure;
- add optional hardware gate behind explicit approval.

Gate:

- completes reference design under the declared tool environment;
- correctly recovers from the injected failure suite;
- never marks complete with a missing mandatory gate;
- produces an evidence bundle another engineer can inspect.

### Phase 7 — Measurement and hardening

**Goal:** prove that the factory is better than a single long agent run.

Compare:

- single agent;
- current hand-authored workflow;
- factory without replicas;
- factory with same-model replicas;
- factory with two-server model diversity;
- factory with human checkpoints.

Measure:

- completion rate;
- false-completion rate;
- verification escape rate;
- median and tail wall time;
- model and tool calls;
- takeover success by failure class;
- human interventions;
- restart recovery success;
- nondeterministic result variance;
- regressions introduced during repair.
- target-time hit rate and prediction error;
- time spent in model work, deterministic tools, queues, infrastructure retry, and human waiting;
- percentage of runs in which deadline pressure incorrectly reduced verification coverage (target: zero).

Gate:

- predefined improvement over current workflow on held-out tasks;
- no increase in false verified-complete results;
- documented operating envelope and known failure modes.

## 25. Test strategy

### 25.1 Unit tests

- schema validation and backward compatibility;
- state-machine transitions;
- failure classifier;
- strategy selection and budget accounting;
- attempt fingerprint and duplicate-strategy prevention;
- resource lease acquisition/release;
- candidate manifest and path validation;
- stale evidence detection;
- compact status rendering;
- deadline parsing, allocation, critical-path computation, reserve protection, and predicted-finish updates;
- safe hard-stop behavior for interruptible and non-interruptible work;
- human-mode decision table;
- resume reconciliation.

### 25.2 Integration tests with fake models/tools

- Run the two-revision board-manual test in 32.5.1 against a local knowledge fixture. Capture the actual worker prompt and tool calls to check the cited passage, context budget, and behavior with human questions on and off. With web access disabled, assert zero web calls.
- worker passes first attempt;
- same worker fails then succeeds;
- same failure repeats and triggers replica;
- diagnostic worker identifies a distinct repair path;
- alternate server is selected;
- first server unreachable/model unloaded;
- both candidates pass but one fails full regression;
- testbench conflicts with the goal contract;
- candidate writes a protected file;
- process stops during a running attempt;
- process stops during promotion;
- canonical workspace changes before promotion;
- human question is answered after restart;
- total budget is exhausted.
- target time becomes unreachable and produces the configured human decision;
- user extends a deadline during a running stage;
- a slow but healthy synthesis task is not mistaken for a stuck model;
- implementation overrun cannot consume the protected verification reserve;

### 25.3 Local-model live tests

Use small tasks that expose known weaknesses:

- multi-file port consistency;
- AXI handshake bug with backpressure;
- signed fixed-point saturation;
- reset/stuck-FSM repair;
- testbench with one intentionally wrong expected value;
- Vivado log with many warnings and one causal error;
- truncated or malformed generated file;
- requirement ambiguity requiring a question.
- two agents selecting incompatible interpretations of the same requirement;
- repeated repairs with no new hypothesis or discriminating check;

### 25.4 FPGA acceptance tests

- existing held-out debug families;
- VerilogEval only as a component-generation signal, not factory proof;
- DMA defect injection suite;
- synthesis/timing tasks;
- private target flow when licence/hardware is available;
- Run the optional RFSoC capture and playback test in 33.7 when the goal includes board verification and the run has board access and approval.
- repeated runs to measure nondeterminism.

## 26. Completion and stop rules

### Complete only when

- goal contract is frozen or all changes are approved and versioned;
- every mandatory artifact exists and matches its manifest;
- every mandatory gate has fresh passing evidence;
- regressions after the last promotion pass;
- final independent review has no unresolved blocking finding;
- optional unavailable gates are explicitly allowed by the goal contract;
- no stage is running, waiting, or unresolved;
- completion report is derived from authoritative state.

### Stop or ask the human when

- requirements are materially ambiguous;
- unresolved assumptions exceed policy, affect acceptance, or reach their expiry checkpoint;
- independent agents disagree and deterministic evidence cannot resolve the disagreement;
- recovery budget is exhausted;
- all eligible servers/models are unavailable;
- required tool/licence/hardware is unavailable beyond its retry window;
- promotion conflicts with user changes;
- a required action exceeds configured authority;
- evidence is inconsistent or supervisor state is corrupt;
- the same normalized failure survives the complete takeover ladder;
- continuing would only repeat an identical strategy.

## 27. Rollout and compatibility

- Add factory support behind a feature flag and keep it off by default.
- Existing workflow JSON remains valid and behaviorally unchanged.
- Start with one bundled DMA factory example, not a general automatic workflow converter.
- Do not enable autonomous resume or hardware steps by default.
- Keep saved-state schema versioned with migrations or explicit refusal for unsupported versions.
- Retain the ability to export a factory run as a normal evidence/report bundle.
- Allow disabling nested jobs, replicas, alternate-server escalation, or automatic promotion independently.
- Document minimum server/tool requirements and degraded behavior.

## 28. Recommended first implementation slice

> Superseded by section 39, the one build specification. Kept for background and reasons.

The smallest valuable slice is deliberately narrower than the full plan:

1. create a DMA-like fixture with design, independent test, and deterministic gates;
2. build a master workflow entirely from current primitives;
3. add one new `takeover` policy supporting:
   - one focused retry,
   - one fresh isolated replica,
   - one alternate-server replica,
   - ask-human on exhaustion;
4. reuse Try on both candidate isolation for the replicas;
5. save attempt records and render a compact textual status;
6. leave persistent child-job trees and dynamic model-requested parallelism for a later phase.

This slice directly tests the key product claim: a weak local-model attempt can fail, be replaced safely, and still reach a verified result without an unbounded loop.

## 29. Decisions still required

1. Which two configured servers/models are the initial fast worker and strong reviewer/takeover pair?
2. Is automatic candidate promotion permitted in autonomous mode, or should the first release always pause before promotion?
3. Should factory run state extend `WorkflowRunState` or wrap a normal workflow run?
4. Are Git worktrees required for factory mode when the project is a clean repository, or may source copies always be used?
5. How much rejected-candidate data should be retained, and for how long?
6. Which Vivado operations may run unattended?
7. Is hardware programming ever pre-authorizable per project?
8. What is the maximum unattended wall time?
9. Which mandatory DMA gates are available on the development PC versus office servers?
10. What measured threshold justifies enabling the factory by default?
11. Which default time policy should the UI select: no deadline, target time, or checkpoint deadline?
12. What minimum percentage or absolute duration must remain protected for verification and final review?
13. Which tools are safe to cancel at a hard stop, and which must be allowed to reach a clean boundary?
14. What assumption-impact levels and unresolved-assumption budget should the default FPGA factory use?

## 30. Definition of done for the factory feature

The feature is done when a user can start a factory run from a bounded FPGA goal and observe the following without hidden manual repair:

- the goal becomes a versioned, reviewable contract;
- the workflow assigns bounded tasks to specialist workers;
- two servers are scheduled safely;
- a deliberately failing worker is stopped by guardrails;
- a fresh replica receives a compact failure packet;
- an alternate model/server can take over;
- writing candidates remain isolated;
- only a gate-passing candidate is promoted;
- prior gates rerun after promotion;
- a process restart resumes or safely reconciles the run;
- the UI explains status and takeover decisions;
- optional human checkpoints work and persist;
- material ambiguity, excessive assumptions, contradictory evidence, and non-discriminating repeated failure create a persistent human question instead of speculative continuation;
- exhausted recovery produces an actionable blocker rather than looping;
- optional deadline mode allocates and revises stage budgets, identifies the critical path, and escalates time-exhausted work;
- time pressure never removes a mandatory gate or converts incomplete evidence into a pass;
- deadline expiry produces a truthful verified-complete, verified-milestone, partial-resumable, blocked, or failed-safe outcome;
- completion is calculated from fresh evidence, not asserted by a model;
- a final report links the goal, promoted artifacts, attempts, checks, reports, and unresolved risks.

Until those conditions are met, describe the implementation as an experimental factory workflow, not a fully autonomous FPGA factory.

## 31. Review (2026-12-05)

The direction is sound, and the claims about existing code mostly hold. The main problem is order: phases 2 to 5 build a large engine before anything shows that replicas and takeover improve results, and earlier measurements suggest they may not.

### 31.1 Checked against the code

- Every named module exists and does what the plan says: `src/subagent.ts` (`ask_agent` is synchronous), `src/escalate.ts` (server escalation after `ESCALATE_AFTER_FAILS = 2` failed checks), `src/guard.ts` (`LoopGuard`: call limit and repeat detection), `src/run-store.ts` (atomic writes, `interrupted` status), and `src/try-both.ts` (source copy or worktree, checkpoint, and manual keep of the chosen attempt's files).
- The workflow schema already has `parallel`, `dependsOn`, `condition`, `onFail`, `pause`, `once`, `afterFailure`, a server per step, and `protect`.
- The listed gaps are real. In particular, human questions are not saved: the run saver skips `question` events, so a waiting question is lost on restart.

### 31.2 Blocking

1. **Measurement comes last (phase 7).** Earlier multi-attempt variants on VerilogEval dev (`results.tsv`, harness baseline 28 passed) all scored lower and took two to three times longer:
   - V, five drafts with majority by simulation: 23;
   - W, V plus arbitration: 22;
   - Y, two sequential drafts cross-checked: 24.

   These runs used Gemma 4 12B on the development laptop (Ollama, about 20 tokens/s, one request at a time), and the drafts timed out on that one slot. The office server models are larger and faster, and two servers remove the single-slot contention, so the result may differ there. It is a warning, not a verdict. Strategy 6 (two parallel candidates) and replicas in general are therefore unproven for the server models. Add a gate after phase 1: the ladder (fresh replica, then alternate server) must beat the current `fpga` agent on held-out tasks, measured on the office server models the factory will use, before any supervisor code is written.

### 31.3 Important

2. **Reuse the existing task suite as fixtures.** `examples/eval/tasks/rtl-debug` already covers this plan's example failures with private judges: `axis-tlast-drop`, `skid-buffer-overwrite`, `valid-ready-deadlock`, `axi-lite-write`, `fifo-full-flag`, `reset-midwork` and others. It also runs in raw, harness, cheap and opencode modes through `examples/eval/scripts/project_tasks.ts`. The DMA reference needs Vivado synthesis, timing and CDC checks that only the office servers have, so it should stay in phase 6 rather than be the first proof.
3. **Existing functions this plan misses:**
   - Typed artifact ports on steps (`inputs`/`outputs`: path or pattern, `required`, `stageAs`, module and port contract). Use them instead of a new `owns` field.
   - `goalChecks` on steps, a list of check steps that must all pass. Build on it instead of a separate `completionGates`.
   - Evidence freshness in `src/fpga/evidence.ts` (`ranBeforeLastEdit`, required checks, completion state). Extend it instead of adding `GateEvidence`.
   - Workflow resume (`/api/runs/:id/resume` with `fromStepId`) and `/answer` for questions, as the starting point for section 19 and section 17.4.
   - `examples/eval/workflows/cheap-first.json`, which is already a small takeover ladder: one raw answer, one check, then repair only on failure.
   - The VerilogEval app run `setup.json` snapshot, comparison variants (skill or MCP on and off), and `examples/eval/scripts/app_run_summary.mjs` for the phase 7 measurements.
4. **Overlapping escalation.** An agent already escalates servers after two failed checks (`src/escalate.ts`). The supervisor's ladder would escalate as well. Define which one acts, or one failure can trigger both.
5. **Phase 2 is too large for one gate.** It covers classification, the ladder, time budgets, critical path, time accounting, legacy mapping, persistence and status. Split it, and remove the time features as below.
6. **Replica copies.** Try on both copies are fine for RTL, but watch copy size for Vivado projects and keep each candidate's build output separate.

### 31.4 Optional: cut from the first release

- Deadline and time-budget mode (sections 14.4 to 14.9, and its parts of phases 2 and 5).
- Persistent child jobs (phase 4).
- The three human modes. Keep current approvals and always pause before promotion.
- Automatic promotion.
- Server profiles with declared strengths; a server per step is enough for now.
- Most phase 0 fault fixtures. Keep only those the first slice handles.

### 31.5 Answers to the review questions

1. **Reuse:** mostly yes. It misses ports, `goalChecks`, evidence freshness, resume, questions and the eval tooling.
2. **Determinism and resume:** the design is reasonable, but questions do not persist today and the escalation overlap is unresolved.
3. **Replica isolation:** yes, with Try on both copies and separate build folders.
4. **Schema size:** larger than needed. Start with ports and `goalChecks`.
5. **Acceptance gates:** present, but no gate measures value until phase 7.
6. **DMA as the test:** it tests one demanding design, not the orchestration. Use the rtl-debug families first.
7. **Cut:** the list in 31.4.

### 31.6 Revised first slice

> Superseded by section 39, the one build specification. Kept for background and reasons.

1. Use rtl-debug held-out tasks as fixtures, with their private judges.
2. Express a `takeover` ladder as data (focused retry, fresh isolated replica, alternate-server replica, ask the human), reusing Try on both isolation.
3. Run it through the Evals project tasks against the current `fpga` agent, recording each side's setup. VerilogEval app runs already save `setup.json`; project-task runs need the same snapshot added.
4. Continue to phase 2 only if the ladder passes more held-out tasks without a large time cost.

## 32. Building the full plan (2026-12-05)

The decision is to build the whole plan in one effort (with a coding agent), not only the first slice in 31.6. That is reasonable: most building blocks exist, as 31.1 shows. This section changes the plan so that a full build stays safe and still tells us which parts help. It replaces the advice in 31.6 to stop after the first slice, but keeps everything else in section 31.

### 32.1 Changes to the phase order

1. **Measure from phase 1, not phase 7.** Build the comparison harness first (31.3, item 2) and run it with the phase's capability on and off. (On the user's setup the server runs happen once, after the full build; see 34.4.)
   - fixtures: the `examples/eval/tasks/rtl-debug` held-out tasks with their private judges, and the change requests on the public test projects from section 33.4 once they exist;
   - compare the current `fpga` agent workflow against the factory, with the phase's new capability turned on and off;
   - save a `setup.json` for each side, as VerilogEval app runs already do, and a Markdown summary like `examples/eval/scripts/app_run_summary.mjs`;
   - record passed, false-complete, wall time and model calls per task.

   Phase 7 then only hardens and documents; it no longer decides.
2. **One flag per capability.** Keep the global factory flag (section 27), and give replicas, alternate-server takeover, child jobs, time budgets and automatic promotion their own flags. A capability that does not improve the numbers is left off, not removed or rewritten.
3. **Split phase 2:**
   - 2a: failure classification, the takeover ladder, attempt records, supervisor state saved atomically, compact status;
   - 2b: time budgets, critical path and deadline mode (sections 14.4 to 14.9). Build 2b after phase 3, once real attempt timings exist to set its defaults.
4. **Do the small, independent fixes first** (one change each, before phase 2a):
   - save `question` events in `src/run-store.ts` (line 198 skips them today) so a waiting question survives a restart; this also helps normal workflows;
   - add the `setup.json` snapshot to project-task runs (`examples/eval/scripts/project_tasks.ts`);
   - add a local command policy for `run_shell` (36.2, item 1), which today only starts commands in the project folder and does not keep them there.
5. **Revised order:** 0 (trimmed, see 32.3) → small fixes → 1 (built on the change-an-existing-project stages, section 33) → survey, baseline and regression gates (33.3) → 2a → 3 → measure → 2b → 4 → 5 → 6 → 7.

### 32.2 Proposed defaults for section 29

These are starting values so coding is not blocked. Change any of them later in one place (the factory defaults module).

1. Servers: the faster office model is the worker; the larger one does review and takeover. Name them in config, not in code.
2. The first release always pauses before promotion. Automatic promotion stays behind its own flag (32.1, item 2).
3. Factory state wraps a normal workflow run. Store it in a companion file next to the run, keyed by run id, so `WorkflowRunState` and saved runs stay unchanged.
4. Source copies always work (Try on both already supports them); a Git worktree is used when the project is a clean repository.
5. Keep each rejected candidate's diff, manifest and evidence permanently. Delete its build outputs (Vivado and simulation folders) when the run ends.
6. Simulation, synthesis and implementation may run unattended; programming hardware never does.
7. Hardware programming is never pre-authorized in this release.
8. Maximum unattended wall time: 8 hours hard stop, adjustable per run.
9. Left to the user: list which gates run on the development PC and which on the office servers, per project.
10. Turn the factory on by default only if, on held-out tasks, it passes more tasks than the current workflow, has zero additional false completions, and takes no more than 1.5 times the median wall time.
11. Default time policy: no deadline.
12. Protected verification reserve: 25% of any time budget, at least 10 minutes.
13. At a hard stop, cancel model calls and simulations; let a running Vivado step reach its next checkpoint, then stop.
14. Three assumption impact levels (low, medium, high). Ask the human on any high-impact assumption or after three unresolved low or medium ones.

### 32.3 Improvements to the design

- **One owner for server escalation.** Agent steps can already switch servers through their `escalate` list (`src/escalate.ts`, after two failed checks). In factory mode the supervisor owns the server choice: factory steps must not set `escalate`, and validation rejects one that does. This settles 31.3, item 4.
- **Reuse instead of adding new fields:** step `inputs`/`outputs` ports instead of `owns`, `goalChecks` instead of `completionGates`, `src/fpga/evidence.ts` freshness instead of a new `GateEvidence`, and the run resume and answer routes for section 19 and 17.4 (31.3, item 3).
- **Keep the failure packet small for local models.** Cap it (about 1,500 tokens): the goal clause concerned, the normalized failure, the first causal error line with file and line, what earlier attempts tried, and a request for a different hypothesis. Never paste whole logs or the previous chat.
- **Attempt fingerprint.** Hash the strategy, the server, and the files changed together with their content. A new attempt with the same fingerprint as an earlier one is refused, which enforces "never repeat an identical strategy" in code.
- **Trim phase 0.** Keep only the fault fixtures the ladder handles: repeated bad edit, server unavailable, command timeout, stale evidence and interrupted run. Add the others when the phase that handles them starts.
- **Fake model for tests.** `test/agent.test.ts` already has a scripted `fakeModel`. Move it to a shared test helper and use it for every supervisor and ladder test, so they need no live server.
- **Keep `src/workflow.ts` from growing.** It is already about 900 lines. Put the factory in `src/factory/` and call it from a few narrow hooks in the workflow runner (step finished, step failed, before promotion), not from code spread through it.
- **Compact status is derived, never stored.** Compute the factory view from the saved state on every request, so the view and the state cannot disagree after a restart.

### 32.4 One engine: the supervisor sits on top of the workflow runner

The factory must not get its own engine for running steps. The existing workflow runner (`src/workflow.ts`) runs every step; the factory adds a supervisor that decides what the runner should run next.

**Why.** The runner already handles step order, parallel groups, `dependsOn`, conditions, `onFail` retries, pauses and questions, a server per step, saved runs, resume, and evidence freshness. The graph view, step cards, run history and the Evals add-on all read normal workflow runs. A second engine would have to copy all of that, and then:

1. a fix to retry, resume or saving in one engine would not reach the other, so behavior drifts and bugs are fixed twice;
2. the UI would not show factory runs without new screens or fragile adapters;
3. the measurement in 32.1 would be unfair: a gain or loss could come from engine differences rather than from the factory's decisions;
4. existing workflows could not use the takeover ladder, although they should benefit from it too.

**Who does what:**

| Supervisor (new, `src/factory/`) | Workflow runner and existing modules (extend, do not copy) |
|---|---|
| Classify a failure from the step result and evidence | Run agent, command, judge and other steps |
| Pick the next takeover strategy; check budgets and attempt fingerprints | Retries, `onFail`, pauses, questions and answers |
| Ask for a fresh replica, an alternate server or a human decision | Isolated copies through the Try on both functions (`src/try-both.ts`) |
| Decide whether a candidate may be promoted | Save, resume and reconcile runs (`src/run-store.ts`, the resume route) |
| Keep factory state in the companion file (32.2, item 3) | Evidence freshness and required checks (`src/fpga/evidence.ts`, `goalChecks`) |
| Derive the compact status | Show runs in the graph, step cards and run history |

The supervisor talks to the runner only through a few narrow hooks (step finished, step failed, before promotion) and through the runner's normal entry points (start a run, resume from a step, answer a question). It never makes a model call, runs a tool or runs a shell command itself.

**Warning signs that a second engine is being built.** Stop and rework the change if it:

- adds a loop that calls models or tools outside `src/workflow.ts` and the agent code;
- adds a run state file or run list that the existing run history does not read (the companion factory file is the one exception, and it only points to a normal run);
- copies step-ordering, retry, pause or resume logic into `src/factory/`;
- adds a factory-only way to copy workspaces instead of reusing Try on both;
- needs a new screen just to see that a factory run exists.

**When the runner cannot do something the factory needs** (for example, child jobs a model requests during a run, in phase 4): extend the runner in a separate, tested change that is useful outside the factory too, then use it from the supervisor. Do not build around the runner.

### 32.5 Changing an agent's skills, tools, context and sources

The factory may change what an agent can do **for one attempt**, automatically. It may only **propose** a lasting change to an agent or a source; the user approves it, and the Evals comparison measures it.

**Decisions passed between agents.** Decisions travel as saved records, never as a previous agent's chat: the goal contract, the assumption ledger, the failure packet (15.1), attempt records, research evidence packets, and the user's answers. A new attempt reads these and nothing else from earlier attempts.

**Per attempt (automatic, through existing step fields).** When the supervisor starts a retry or a fresh replica, it may set, for that attempt only:

- skills: preload with the step's `skills`, hide with `excludedSkills`;
- tools and MCP servers: the step's `tools` and `excludedMcpServers`, limited to what the agent's definition and the library already allow;
- server: the other configured server (the supervisor owns this choice, see 32.3);
- retrieval: a `research` step before the attempt, with its evidence packet added to the attempt's context.

The supervisor chooses these from a fixed table in the factory defaults, keyed by failure class. Examples:

| Failure class | Added for the next attempt |
|---|---|
| Numeric mismatch (width, signedness, saturation) | fixed-point skill, calculator tools |
| Handshake or protocol failure (AXI, AXI-Stream) | the protocol skill; a research step on the rule involved (for example TLAST under backpressure) |
| Tool error (Vivado, Vitis) | a research step on the error text against the tool documentation sources |
| Same failure after a focused retry | fresh replica on the other server, with the failure packet |

Agents can still load further skills themselves during a step, as they do now. The table is data, so it can be tuned without code changes, and each row is measured on the held-out tasks (for example "research, then retry" against "retry only").

**Retrieval sources.** Research uses the existing research step, the research agents (office knowledge: `knowledge_search`, `read_file`; web: `web_search`, `web_fetch`) and documentation MCP servers. Each project lists its allowed sources in the factory defaults:

- local knowledge folders and documentation MCP servers are allowed by default;
- web search is off by default, because the query text leaves the machine; a project turns it on explicitly;
- derive the initial query from the goal and project survey. On a retry, narrow it using the requirement and first causal error in the failure packet. External queries include only the public identifiers and technical question needed for the lookup. Keep project source local.

#### 32.5.1 How the factory selects evidence on its own

The user supplies the goal. The factory selects the questions, documents and passages for each step from the sources the project can access. For example, given “keep the current ADC input and capture into DDR,” the survey agent first determines which input the existing design uses.

1. **Identify the missing fact.** Before an edit or retry, use the goal and current project map to identify facts that could change that decision. Reuse a saved finding if its source revision and inputs still match. Search only for the remaining gaps.
2. **Choose a source that can answer the question.** Read the project's block-design Tcl or a fresh IP configuration report for the configured ADC tile. Use the schematic for the exact board revision for physical connector wiring. Use matching vendor IP documentation for supported clock settings. Search the configured knowledge index by part, revision and topic, then open the relevant section to check the result. Use project-enabled web sources when local evidence is insufficient.
3. **Keep each finding traceable.** Save the question, the fact with units where relevant, its scope, and a short supporting excerpt or tool result with a file and line, report field, or document revision and page. Check that the reference resolves and the evidence supports the value for this target. Where possible, cross-check a consequential value with an independent project command. A search hit from another board revision can guide the next query. It cannot establish a fact about this board.
4. **Bound both research and the worker prompt.** Limit search rounds and elapsed time per question within the stage budget. Read long documents by section. Keep full outputs in run artifacts and pass each worker only the findings its step uses, their references, and relevant open questions. Size that packet to the receiving model's remaining input budget after reserving space for its instructions, tools and reply. A worker can request another specific lookup. Stop searching once the question is answered or the budget is exhausted.
5. **Handle uncertainty per dependent step.** If sources conflict, use a targeted lookup or an allowed read-only check that could distinguish them. If a material fact is still unknown and questions are enabled, ask one focused question with what was checked. With questions disabled, continue independent work and consider alternatives permitted by the goal. If the step still requires the missing fact, record it as blocked and report exactly what would unblock it. A delegated design choice can be recorded as a choice. A physical fact such as the connected reference clock requires evidence.

**Acceptance test.** Give the factory two board manuals with different clock mappings, the project revision, and enough irrelevant text to exceed the worker's context window. Verify that it retrieves the matching passage unaided, cites the correct value and fits the worker's budget. Repeat with the revision missing and no permitted lookup that can distinguish the boards. Verify that the interactive run asks, the unattended run completes an independent step, and neither run marks the dependent clock change verified.

**Lasting changes (proposal only).** The factory never edits an agent definition (`agent.json`), a skill file, the MCP library or the knowledge index during a run. It may write a proposal into the run's report, for example:

- add skill X to agent Y, or a new skill drafted from a fix that worked;
- attach an MCP server to an agent, or change an agent's default server;
- index a new knowledge folder, or add a research agent for a new source.

The user approves or rejects each proposal. An approved skill or source change is then measured with the Evals comparison variants (on against off, each side's `setup.json` saved) before it is relied on. This keeps one lucky fix from quietly changing every other workflow that uses the same agent.

| Change | Per attempt (automatic) | Lasting (proposal, user approves, Evals measures) |
|---|---|---|
| Skills | Preload or exclude skills by failure class | Add a skill to an agent, or draft a new skill |
| Tools and MCP | Turn on allowed tools or MCP servers for the attempt | Attach a new MCP server to an agent |
| Retrieval | Research step from the project's allowed sources, findings passed to the retry | Add a knowledge folder, MCP server or research agent |
| Server and model | Switch to the other server | Change an agent's default server |

### 32.6 Semi-autonomous improvement loop

The factory (loop 1) works on one goal and does not change itself. Improving the harness (loop 2: skills, prompts, workflows, the 32.5 table, research sources) runs as a separate loop that experiments on its own but changes nothing the user relies on without approval. It automates the existing autoresearch method in `briefs/autoresearch.md`; it does not replace it.

**Why not fully autonomous.** The scores are noisy (the same harness scored 28 and 29 of 39 on dev; on a smaller model the same code scored 22 to 25), the dev set is small enough to overfit, an optimizer can learn to satisfy the judges instead of writing good RTL, VerilogEval is only a proxy for everyday FPGA work, and each scoring run takes hours. A loop that kept every change that scored higher would keep noise and drift.

**One series (for example overnight):**

1. **Pick an idea from failures.** Read the failing traces of the latest dev run, group the failures, and pick one change aimed at the largest group. Proposals from factory runs (32.5, lasting changes) and entries in `docs/rounds/ideas.md` are also candidates. One change per experiment.
2. **Build it as a variant, not an edit.** The change exists only as an Evals comparison variant (skill, MCP or workflow on against off) or on an experiment branch. Agent definitions, skills and default workflows in use are not touched.
3. **Score on dev only.** Run the 39 VerilogEval dev problems on the office server models, saving `setup.json` for both sides. Rank by the three numbers in `briefs/autoresearch.md`: dev pass count, designs passing the quality gate, median seconds.
4. **Apply the noise rule.** Keep a candidate only if it gains at least 3 dev problems, or is equal and simpler or faster with nothing worse. A gain of 1 or 2 is rerun once. Everything else is discarded and logged.
5. **Log every result.** Append each experiment to `results.tsv` and the series report in `docs/rounds/`, kept or discarded, with the run folder and the reason.
6. **Confirm at the end of the series, not during it.** Kept candidates get one held-out confirmation: the 117 VerilogEval held-out problems and the `rtl-debug` held-out project tasks with their private judges. Held-out results are never used to choose between ideas or to tune a change.
7. **Report and stop.** Write a short summary for the user with `examples/eval/scripts/app_run_summary.mjs`: each kept candidate, its dev and held-out numbers against the current default, time cost, and the problems it newly passed or newly failed.

**What the user decides.** Promoting a candidate into the default agents, skills or workflows. Nothing becomes a default without that approval. Rejected candidates stay in the log so they are not tried again unchanged.

**Limits.**

- The loop may not edit benchmark problems, judges, fixtures, the dev/held-out split or the quality gate.
- A series has a budget (number of experiments and wall time) and stops when it is spent, or after three experiments in a row that change nothing.
- It runs only on the configured office servers, and pauses while a user run or factory run needs the same server.
- Research for new ideas uses the project's allowed sources (32.5); web search follows the same off-by-default rule.
- The noise threshold is remeasured when the model or server changes: run the unchanged harness twice and use the spread.

**Build order.** This loop needs the measurement harness from 32.1, item 1, the comparison variants and `setup.json`, and the summary script, all of which exist or are planned first. Build it after phase 3, once the factory's own capabilities are being measured the same way.

### 32.7 Rules for the builder

- One phase (or one small fix from 32.1) per pull request into the `factory` branch (34.4), each with its own tests (fake model, no server). The comparison numbers come from the single measurement session in 34.4.
- Existing workflows, saved runs and the Evals add-on must behave exactly as before with the factory flag off; the full test suite must pass on every pull request.
- Do not create a second orchestration system. Follow 32.4: the supervisor decides, the existing workflow runner runs. Extend workflows, Try on both, run store, evidence and escalation as listed in 31.3 and 32.3.
- Keep the factory general (section 33): no stage, gate, schema or prompt may assume a particular design or change, such as the DMA or the BRAM-to-DDR examples; task specifics belong in the goal contract, skills and fixtures. Build kind A (change an existing project) first.
- No real model or hardware in unit and integration tests; live model runs only in the measurement step.
- The repository is public: no private board, customer or organization names in code, fixtures or docs.
- When the measurement session shows no gain for a capability, leave its flag off and report the numbers; do not tune the fixtures or judges to make it pass.

## 33. Task kinds: the factory is general, every named design is an example

The factory is a general FPGA development system. Every specific design in this plan is an example used to explain and test it: the DMA (sections 2, 9, 15, 18, 21 and phase 6) and the BRAM-to-DDR change (33.7) alike. No stage, gate, schema, skill table or prompt may be built around one of them. Where earlier sections say "DMA", read "the task in the goal contract".

The factory handles two kinds of task:

- **A. Change an existing project.** Most everyday work: add or replace a block, move a buffer, change an interface, add a clock domain, port a feature. The hard parts are understanding an unfamiliar project, keeping everything that already works, and keeping RTL, block design, constraints and software consistent.
- **B. Build a new block or design.** For example a DMA, a FIFO, a filter, a register block or a protocol bridge, alone or to be integrated into a project later.

Both kinds use the same supervisor, takeover ladder, per-attempt changes (32.5), evidence model and completion rules. They differ in the first stages and in which gates apply. Kind A is built first, because it is the more common work and it needs pieces (survey, baseline, regression) that kind B can reuse when a new block is integrated.

### 33.1 Stages for kind A (change an existing project)

1. **Survey (read-only).** Read the whole project before changing anything: block design Tcl, RTL, constraints, IP configuration, software, build scripts and existing tests. Write a **project map** artifact:
   - the files and what each is for;
   - block design cells, interfaces and the address map;
   - clocks, resets and clock-domain crossings;
   - data paths with their rates and widths;
   - every place the change will touch, and everything that reads or writes those places;
   - how to build, simulate and test the project.
2. **Baseline.** Build and check the unchanged project with its own commands: simulation, block design validation, synthesis, implementation, timing, address map, resource use and software build. Save the results as the **baseline evidence**. A gate the project cannot run yet is recorded as unavailable, not skipped silently.
3. **Research.** Look up what the change needs from the project's allowed sources (32.5): IP and tool documentation, local knowledge, documentation MCP servers. The findings go into a research evidence packet with references.
4. **Plan, then the user decides.** Write the goal contract and the design options, each with its trade-offs, risks and the checks that will prove it. The run stops for the user to choose. Decisions about architecture, interfaces, resources and anything touching hardware belong to the user.
5. **Implement in stages.** One bounded change per stage (RTL, block design, constraints, software), each followed by its own gates, with the takeover ladder and per-attempt changes (32.5) on failure.
6. **Integrate and regress.** Rebuild everything and rerun every baseline gate plus the new gates.
7. **Hardware (user).** Any test on a board is run or approved by the user.
8. **Final review and report.** An independent review against the goal contract, and a report linking the project map, baseline, decisions, changes, evidence, and open risks.

### 33.2 Stages for kind B (build a new block or design)

1. **Intake.** Turn the request into a goal contract: interfaces, behavior, limits, and the checks that will prove it.
2. **Research.** As in kind A, from the allowed sources.
3. **Architecture, then the user decides.** Propose the structure and its options; the run stops for the user to choose.
4. **Interfaces first.** Fix ports, packages and register maps before the internals.
5. **Components in stages.** One component per stage with its own tests, in parallel where they share no files.
6. **Independent verification.** Tests and assertions written by a separate helper from the goal contract, not from the design (the existing testbench helper agent).
7. **Integrate, synthesize, close timing.**
8. **If it goes into a project,** continue with kind A stages 1, 2 and 6 for that project, so the integration gets a survey, a baseline and a regression check.
9. **Final review and report,** as in kind A.

Section 21.1 shows how one example (a DMA) splits into these stages.

### 33.3 Gates every task gets

- **Freshness.** Every gate result is newer than the last edit (`src/fpga/evidence.ts`).
- **Timing and resources.** WNS and WHS at or above zero (the existing `fpga-timing-check`); resource use within the limit the goal contract sets.
- **Cross-file consistency.** Addresses, register offsets, widths and buffer sizes agree between block design, RTL, constraints and software headers; a deterministic check compares them.
- **Independent tests pass,** written from the goal contract.

Kind A, and kind B when it is integrated into a project, also gets:

- **Baseline regression.** Every gate that passed in the baseline still passes, or its change is listed in the goal contract as expected.
- **Address map and interface diff.** Only the address ranges, ports and interfaces the plan names may change (extends the existing `fpga-bd-addr-check`).

### 33.4 Task-specific gates come from the goal contract

The goal contract lists the extra gates a task needs; the factory code does not know about particular designs. Skills and fixtures supply the knowledge. Examples:

| Example task | Extra gates in its goal contract |
|---|---|
| Move a buffer from BRAM to DDR (kind A) | throughput budget, backpressure simulation, software cache handling (33.7) |
| Build a DMA (kind B) | the verification families in 21.2 |
| Add an AXI-Lite register block (A or B) | register map matches the software header; read/write and reset-value tests |
| Add a clock domain (kind A) | every crossing synchronized; timing constraints for the new clock |
| Widen a data path (kind A) | no truncation or overflow at the new width; bit-exact comparison with a reference model |

### 33.5 New pieces needed

- A **survey step**: a read-only agent step (or research step with `read_file`) that writes the project map in a fixed format, checked for required fields.
- A **baseline evidence** record reusing the evidence model, and a comparison command for the regression gate.
- The **cross-file consistency** check.
- A **gate list in the goal contract**, so task-specific gates are data rather than code.
- Skills for the example tasks as they need them (for example DDR and DMA), added through 32.5 and measured.
- **Test projects and task sets** (33.6).

### 33.6 Fixtures and measurement

- **Public test projects** in the repository: small, complete projects that build in Vivado batch mode, with tasks of both kinds and private judges. Kind A examples: move a buffer from BRAM to DDR, add a register block, widen a data path, add a clock domain, replace polling with an interrupt. Kind B examples: a DMA, a FIFO, a filter, a protocol bridge. Each also gets injected defects (a broken handshake, an overlapping address, a software header that disagrees with the block design, a clock-domain crossing without synchronization). Only generic designs and parts supported by the free Vivado edition; no private project content.
- **Dev and held-out split.** Tasks are split as VerilogEval is; held-out tasks are used only for the end-of-series check (32.6), so the factory is not tuned to the examples.
- **The user's real projects** are the final acceptance tests. They stay outside the repository, and their results are kept privately.
- Measured as in 32.1: the current `fpga` agent with the `bd-update` and `vivado-feature` workflows against the factory, on held-out tasks of both kinds.

### 33.7 Worked example (kind A): moving a capture buffer from BRAM to DDR

An existing design writes a sample stream (for example from an RF data converter) into on-chip BRAM, and software reads it. The change moves the buffer to DDR for longer captures, keeping everything else working.

- **Survey finds:** who writes the BRAM and at what sample rate and width; who reads it; the BRAM controller and its addresses; the clocks; the software that reads the buffer.
- **User decides:**
  - PS DDR through the PS high-performance ports, or a PL DDR controller;
  - AXI DMA, a datamover, or a custom AXI master;
  - buffer size and count;
  - whether to keep the BRAM path as a fallback.
- **Extra gates in its goal contract:**
  - **Throughput budget:** a deterministic calculation of sample rate × sample width against the chosen port and DMA bandwidth, with a margin set in the goal contract. BRAM writes never stall but the DDR path can, so samples could be lost silently.
  - **Backpressure simulation:** the stream path against an AXI memory model with random stalls; a scoreboard proves no lost or duplicated samples.
  - **Software:** the buffer is read through the DMA buffer with cache invalidation, and the software builds.
- **Hardware:** a capture on the board, run or approved by the user.

**RFSoC variant.** The goal is to keep the current ADC input, change its sample rate, capture into PS DDR through AXI DMA, and preserve DAC playback. The survey reads the active tile, stream width and DMA path from the project. Research applies 32.5.1 to find the reference clock for this board revision and supported settings for the installed RFDC IP. Those findings feed the clock configuration and throughput check. With an unresolved clock source, the buffer and software work can proceed wherever they are independent of the rate.

For the board test, record DAC playback on the baseline design. After the change, check tile PLL lock where the configuration uses a PLL, feed a known tone into the selected ADC input, and read the requested number of samples from DDR. Verify the sample count, the tone frequency at the requested effective stream rate, and DAC playback against its baseline, using tolerances recorded in the goal. An unattended run under section 36 reports which build and simulation checks passed and leaves this board test pending.

### 33.8 Where this fits in the phases

- Phase 1 builds its first factory workflow from the kind A stages (33.1), reusing the steps of `bd-update` and `vivado-feature`.
- The survey, baseline and regression gates come before the replica and child-job work, because every kind A task and every integration needs them.
- Phase 6 becomes "reference tasks": it runs a held-out mix of both kinds from 33.6. The DMA (section 21) and BRAM to DDR (33.7) are two tasks in that mix, not the targets of the phase.

## 34. Size, difficulty and value (2026-12-05)

An estimate for building with a coding agent while the user reviews and tests. The bottleneck is not writing code but slow Vivado builds, model runs that take hours, and review time.

| Part | Size | Difficulty | Likely value |
|---|---|---|---|
| Small fixes (save questions, setup snapshot for project tasks) | about 1 day | easy | medium: helps current workflows too |
| Kind A stages: survey, baseline, regression check, cross-file consistency check, gate list in the goal contract | 1 to 2 weeks | medium | high |
| Public test projects with private judges (both kinds, dev and held-out) | 1 to 2 weeks | hard and tedious | essential: without them nothing is measured |
| Supervisor, takeover ladder, saved state and resume | 1 to 2 weeks | hard (state and restart edge cases) | medium, must be measured |
| Per-attempt skills, tools and research by failure class (32.5) | about 1 week | medium | medium to high: cheap, aimed at real knowledge gaps |
| Fresh replicas and promotion (reusing Try on both) | about 1 week | medium | unproven: earlier multi-attempt variants scored lower |
| Semi-autonomous improvement loop (32.6) | about 1 week | medium | high over months |
| Time budgets and deadlines (phase 2b) | about 1 week | medium | low |
| Child jobs and parallel subwork (phase 4) | 1 to 2 weeks | hard | low and unproven |
| Human modes and factory UI (phase 5) | 1 to 2 weeks | medium | medium |

**Total for everything:** roughly 2 to 3 months.

### 34.1 What is hard

1. **Test projects with good judges.** Each needs a working Vivado project, change requests, and checks that cannot be gamed. The whole measurement depends on them.
2. **Saved state and resume.** Long runs will be interrupted; resuming exactly where a run stopped, without corrupting files, is where bugs hide.
3. **The model's ceiling.** The factory does not make the model smarter. Local models struggle to keep Tcl, RTL and software consistent; the checks catch it, but a model still has to fix it. On VerilogEval the harness gained 3.2 points over the raw model (docs/rounds/2026-12-04-verilog-compare-full.md); harder project tasks may gain more from tools and checks, but that is not yet measured.
4. **Few samples, high noise.** Each real task takes long, so each experiment has a handful of results, not hundreds. Use the noise rules in 32.6.

### 34.2 Where the value is

- **Survey, baseline, regression and consistency checks** target the most common real failure: breaking something that worked, or files that disagree. They help even without any model improvement, and they are useful on every task.
- **Plan, then the user decides** stops the model from making architecture choices the user would reject later.
- **Test projects** turn "it seems to help" into numbers.
- **Per-attempt skills and research** close knowledge gaps cheaply.

The most complex parts with the least evidence are child jobs and time budgets, and replicas until measured.

### 34.3 Build order and decision point

> Superseded by section 39, the one build specification. Kept for background and reasons.

1. Build first, in this order: the small fixes, kind A stages and gates (33.1, 33.3), the public test projects (33.6), the supervisor and takeover ladder (phase 2a), and per-attempt changes (32.5). About 4 to 6 weeks.
2. Then measure on held-out tasks of both kinds: the current `fpga` agent with `bd-update` and `vivado-feature` against the factory (32.1).
3. **If the factory is better** by the rule in 32.2, item 10, continue with replicas, the improvement loop, the UI, and only then time budgets and child jobs, each behind its own flag and measured.
4. **If it is not better,** stop there. Keep the survey, baseline, regression and consistency checks, which are useful on their own, and report the numbers before any further work.

### 34.4 Delivery for this setup: one branch, one measurement session

Testing on the office servers takes the user's time and effort, so the plan is built in full first and measured once, instead of measuring on the servers after every phase. This overrides the per-phase server measurement in 32.1, item 1, and the decision point in 34.3; the build order in 34.3 still applies, and the build continues through all phases.

**Branch.**

- All factory work goes on a `factory` branch. `master` stays as it is until the measurement shows the factory helps.
- Exceptions that go to `master` right away, because they help current workflows: saving `question` events across restarts, the `setup.json` snapshot for project-task runs, and the local command policy for `run_shell` (32.1, item 4).
- If the factory does not help, the branch is not merged and nothing in the current app changes. If it is merged and later found not useful, its global flag stays off (the default), and existing workflows behave as before.

**Testing during the build (no server).**

- Every phase is tested on the development PC with the scripted fake model (32.3) and no hardware: state transitions, the takeover ladder, resume after a restart, gates, promotion and isolation.
- The full test suite must pass on every pull request into `factory`, and existing workflows must behave unchanged with the flag off.
- A short live smoke test with the local laptop model is allowed for wiring only; it is never used to judge whether a capability helps.

**One measurement session on the servers (for example overnight).**

1. Prepare a run list on the held-out tasks of both kinds (33.6), using the Evals project tasks with `setup.json` saved for every side.
2. Run these variants, each a flag setting on the same build:
   - the raw model, one answer with no tools, and OpenCode where it runs (37.2, item 1);
   - the current `fpga` agent with `bd-update` and `vivado-feature` (no factory);
   - factory with kind A stages and gates only;
   - plus the supervisor and takeover ladder;
   - plus per-attempt skills, tools and research (32.5);
   - plus replicas;
   - plus any further capability that was built (time budgets, child jobs), one at a time.
3. Write one report with the summary script: pass count, false completions, wall time and model calls per variant, and the tasks each variant newly passed or failed.
4. Decide per capability with the rule in 32.2, item 10: a capability that does not help keeps its flag off. The user decides whether to merge `factory` into `master`.
5. If the results are within noise, repeat the session once before deciding (32.6).

**What the factory is, for the user.** A workflow, not a new screen: it is picked in the Workflows screen, given a goal, and started like any workflow; its stages appear in the graph view and run history. The supervisor works behind the workflow runner. Its status and questions appear inside the Workflows screen, and measurement uses the existing Evals screen.

## 35. Lessons from other agent systems (2026-12-05)

A review of how other long-running agent systems are built (Anthropic's harness and multi-agent work, Claude Code, Factory, Grok 4 Heavy, SWE-agent, and work on small local models), checked against this plan. Sources are listed in 35.6.

### 35.1 The overall shape is right

- Anthropic separates **workflows** (models and tools run through predefined code paths) from **agents** (the model directs its own process), and recommends the simplest design that works. A long FPGA task with known stages and objective checks fits a workflow with agents inside bounded stages, which is this plan's design (section 1, 32.4).
- Factory's long-running mode uses the same shape: an orchestrator that plans and decomposes the goal and drives the work through validation gates.
- Anthropic's long-running harnesses rely on the same ideas as this plan: a structured goal file, one bounded piece of work at a time, objective tests before anything is marked done, and saved artifacts instead of chat history.

What follows are the practices those systems use that this plan does not yet state.

### 35.2 Additions to the design

1. **A "done" contract before each stage.** In Anthropic's planner, generator and evaluator harness, the generator and evaluator agree before each sprint on what "done" means and how it will be checked, before any code is written. Add this per stage: the worker proposes the stage's done criteria and the exact checks; the reviewer (or the supervisor's rules) approves them; the contract is then protected, and the stage passes only on those checks. This bridges the goal contract (high level) and the gates (concrete).
2. **The goal contract as JSON, with only a status field the model can change.** Anthropic found models less likely to rewrite JSON than Markdown, and allowed agents to change only a `passes` flag in the feature list. Keep the goal contract and stage contracts as JSON, protected; agents may only set a requirement's status through a tool, and the supervisor sets "pass" only from gate evidence.
3. **Start each stage by getting bearings, end it in a clean state.** Anthropic's coding agent begins every session by reading the progress file and the git log and running a basic end-to-end check, so it does not build on a broken state; it ends by committing and writing a progress entry. Add:
   - a **progress log** (short, human-readable, appended by the supervisor) next to the project map;
   - at stage start: read the progress log, the project map and the stage contract, then run a fast smoke check (compile and a short simulation) before editing;
   - at stage end: a checkpoint commit in the candidate and a progress entry; no stage ends with a half-done edit.
4. **A fresh context at every stage boundary, not only after failures.** Anthropic describes models losing coherence as the context fills, and "context anxiety" (wrapping up early near the limit); a context reset with a structured handoff fixed it where compaction did not. Local models have small windows and lose coherence sooner, so each stage starts a new agent session from artifacts (contract, project map, progress log, failure packet). Prose summaries never replace structured state (section 6 already requires this). Factory's compaction research found file tracking the weakest part of every summarization method: the supervisor keeps the list of changed files itself.
5. **A skeptical, calibrated evaluator, separate from the worker.** Anthropic found that agents praise their own work, and that even a separate evaluator approved work after finding real bugs until its prompt was tuned. Tuning a separate evaluator to be skeptical was far easier than making a worker critical of itself. Add:
   - the reviewer must exercise the design (run the simulation, read the waveform table, check the reports), not only read the code;
   - each review criterion has a hard threshold; any one below it fails the stage with specific findings;
   - calibration: compare the reviewer's verdicts with the user's on a few saved cases, add those as worked examples, and repeat when the model changes;
   - an LLM review never overrides a failed gate, and never alone passes a stage.

   Anthropic also found the evaluator is worth its cost only where the task is beyond what the model does reliably alone. With local models that is most FPGA work, so keep it on, but measure it like any capability.
6. **Planner at goal and architecture level only.** Anthropic's planner was kept to product context and high-level design, because wrong technical detail written early cascades into everything after it. The plan stage (33.1, 33.2) should fix interfaces, constraints and options, and leave implementation detail to each stage's contract.
7. **Triage before the factory.** Anthropic's research system scales effort to the task (one agent and a few tool calls for simple questions, many subagents only for complex ones). Add a first step that routes small tasks (one module, one fix) to the cheap-first or a normal workflow, and only large tasks to the full factory.
8. **Parallel work only where tasks are independent.** Anthropic's multi-agent research system beat a single agent by 90.2% on breadth-first research, but used about 15 times the tokens of a chat, and Anthropic notes that tasks needing shared context or with many dependencies between agents fit poorly. In this plan: parallelize reading (survey, research) and independent components; keep integration and anything touching shared files sequential.
9. **Parallel attempts need a deterministic judge and spare capacity.** Grok 4 Heavy runs several agents on the same task in parallel, compares their results, and a leader presents the best answer, roughly ten times the compute. The local equivalent is replicas (phase 3). Two conditions from this plan's own data: select the winner by gates (simulation, synthesis), never by a model vote; and run replicas only when the servers have parallel slots, because on one slot the earlier multi-attempt variants timed out and scored lower.
10. **Every component is a bet; remove one at a time.** Anthropic's harness author notes that each harness part encodes an assumption about what the model cannot do, which goes stale as models improve, and that cutting several parts at once made it impossible to tell which ones mattered. In the measurement session (34.4), besides adding capabilities one at a time, also run "everything except one" variants, and rerun them when the model changes. Remove parts that no longer help.

### 35.3 Additions for local models

The plan's section 6 already covers most local-model failure modes. Add these:

1. **Design the tools for the model.** SWE-agent showed that the agent-computer interface matters as much as the model: a small set of view, search and edit commands, and a linter that rejects an edit that does not parse. For this plan:
   - only the tools a stage needs (Claude Code gives subagents their own tool lists the same way);
   - an edit is rejected at once if the file no longer parses (an Icarus or Verilator parse for RTL, a Tcl syntax check for block designs), with the error shown, before the model continues;
   - short tool outputs with the first causal error and the file and line, full logs kept by path;
   - error messages that say what to do next.
2. **Test the tool descriptions.** Anthropic treats agent-tool interfaces as seriously as human interfaces and had an agent test and rewrite unclear tool descriptions. Run each stage's tools against the local model on a few cases and fix descriptions the model misuses.
3. **Constrained output where the server supports it, measured.** Grammar-constrained decoding (llama.cpp GBNF, JSON-schema outputs) removes malformed tool calls, but one study found it can lower accuracy for a small model, and valid syntax is not a correct choice. Turn it on per server as a measured variant; always validate the content of a call in code; cap repair retries (section 6 already bounds them).
4. **Load context only when needed.** Claude Code loads only skill names and descriptions at the start and the full skill on use; Factory defers unused instructions and tool schemas until they are needed. Apply the same to tool schemas per stage, not only skills, so the small context holds the task, not unused instructions.
5. **Keep the prompt prefix stable.** Local servers reuse the cached prompt prefix. Put fixed content (role, skills index, contract) first and in the same order every call, and append changing content after it, so each call does not recompute the whole prompt.
6. **Low temperature for tool and edit steps,** higher only where variety is wanted (alternative hypotheses, replicas). Record it in `setup.json`.

### 35.4 Already in the plan (confirmed by these sources)

- Subagents with their own context that return a short result (Claude Code subagents; this plan's workers and failure packets).
- Objective gates decide completion; model text never does (Anthropic's feature list and testing lessons).
- Briefs with an objective, an output format, allowed tools and sources, and clear boundaries (Anthropic's delegation lesson; this plan's section 15).
- Stopping and asking instead of guessing, saved state, resume, and bounded retries.

### 35.5 Where these go in the build order

- Items 35.2.1 to 35.2.4 (stage contract, JSON contract, bearings and clean state, fresh context per stage) and 35.3.1 (tool design and the parse check on edit) belong in the first build (34.3, step 1): they are cheap and help every stage.
- 35.2.5 (calibrated evaluator) and 35.2.7 (triage) go with the supervisor (phase 2a).
- 35.2.9 (replica conditions) goes with phase 3.
- 35.2.10 and 35.3.3 (ablation and constrained output) are variants in the measurement session (34.4).

### 35.6 Sources

- Anthropic, Building effective agents: https://www.anthropic.com/engineering/building-effective-agents
- Anthropic, Effective harnesses for long-running agents (Nov 2025): https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents
- Anthropic, Harness design for long-running application development (Mar 2026): https://www.anthropic.com/engineering/harness-design-long-running-apps
- Anthropic, How we built our multi-agent research system: https://www.anthropic.com/engineering/multi-agent-research-system
- Anthropic, Effective context engineering for AI agents: https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
- Claude Code documentation, features overview and subagents: https://code.claude.com/docs/en/features-overview and https://code.claude.com/docs/en/sub-agents
- Factory, Compressing context: https://factory.ai/news/compressing-context ; Deferred context engine: https://factory.ai/news/deferred-context-engine ; software factory architecture: https://factory.ai/articles/what-is-a-software-factory-architecture
- xAI, multi-agent model documentation: https://docs.x.ai/developers/model-capabilities/text/multi-agent ; Grok 4 Heavy description: https://officechai.com/miscellaneous/elon-musk-explains-how-grok4-heavy-xais-multi-agent-reasoning-model-works/
- SWE-agent paper: https://arxiv.org/abs/2405.15793 ; agent-computer interface notes: https://princeton-nlp.github.io/SWE-agent/background/aci
- Constrained decoding for small models: https://arxiv.org/pdf/2510.07248 ; GBNF grammars in practice: https://dev.to/janpauldahlke/how-i-use-gbnf-grammars-to-make-small-local-models-stop-hallucinating-json-46g

Notes: Factory's material is self-reported; xAI has published little about Grok 4 Heavy beyond parallel agents with a leader that combines their work; the Grok description above comes from xAI's documentation and press coverage.

## 36. YOLO mode: run without interruptions inside hard walls (2026-12-05)

A fourth human mode next to the three in section 17, for runs the user starts and leaves alone. The factory makes the decisions it would normally ask about, keeps going, and reports everything at the end. What it can never do is fixed in code, not in prompts, and YOLO cannot turn any of it off.

### 36.1 What YOLO changes

Compared with the autonomous mode (17.1), YOLO does not stop for:

- **plan decisions** (33.1 step 4, 33.2 step 3): it takes the option its plan recommends, records the choice with its reason and impact in the assumption ledger, and continues;
- Resolve **ambiguities in design intent** by choosing within the options the goal permits and recording the reason. For missing project or hardware facts, apply the unattended research rules in 32.5.1.
- **promotion**: a candidate that passes all gates is promoted with a checkpoint commit, but only into the run's own branch or copy (36.3), never into the user's working folder;
- **retries, server switches, per-attempt skills, tools and research** (32.5), within the budgets.

What YOLO does not change: every gate still runs and must pass, the reviewer still reviews, protected files stay protected, and completion still comes only from fresh evidence. YOLO removes waiting for the user, not checking.

When it would have asked a question it cannot answer by choosing (for example, every option needs hardware the run may not use), it marks that part blocked, continues with everything else, and lists it in the report.

### 36.2 Hard walls (always on, fail closed)

1. **Stay in the workspace.** All writes happen in the run's isolated copy or worktree. File tools already refuse paths outside the workspace (`resolveInWorkspace` in `src/tools/paths.ts`). The shell does not: `run_shell` only starts in the project folder, so a command can still reach outside it. Before YOLO exists, add a local command policy (allow, ask, deny), built like the host safety checks in `src/tools/hosts/safety.ts`. It refuses:
   - absolute paths and `..` that leave the workspace, and changes of directory outside it;
   - administrator commands (`sudo`, `runas`), service, registry, disk, user and system settings;
   - installing or removing software outside the workspace;
   - deleting outside the workspace, and recursive deletes of the workspace root;
   - reading credential locations (SSH keys, cloud and Git credentials, `.env` files outside the project);
   - stopping or changing processes the run did not start.

   In YOLO, "ask" counts as "deny". Where possible, run YOLO runs in an isolated environment as well (a container, a separate WSL distribution, or a low-privilege user that can see only the run's copy), so a policy gap still cannot reach the rest of the machine.
2. **No network beyond what the run needs.** Only the configured model servers and the project's allowed research sources (32.5); web search stays off unless the project allows it. No `git push`, no uploads, no package downloads, no `curl`/`wget`/`ssh`/`scp` to other hosts.
3. **No hardware.** No programming devices, no JTAG or hardware-manager Tcl (`open_hw_target`, `program_hw_devices` and similar), no reboot, power or PCI reset, no remote host actions that change state. Hardware stages are marked "waiting for user" in the report.
4. **The user's folder is not touched.** YOLO works on a copy or a branch; at the end the user reviews the result and merges it, or throws it away.
5. **Budgets.** Wall time (8 hours by default, 32.2 item 8), attempts per stage, total model calls, and disk use for build outputs. When one runs out, the run stops safely and reports.
6. **The goal cannot be weakened.** YOLO may fill gaps in the goal, but may not remove or relax an acceptance gate, delete or weaken a test, or edit protected files, judges or the goal contract's criteria.
7. **No secrets in prompts, traces or reports** (section 23).
8. **Stop at any time.** A stop button in the Workflows screen, and a stop file in the run folder for runs started from the command line; both leave the run resumable.

Every refused action is logged with the command and the reason. Many refusals in one run are a warning sign and go at the top of the report.

### 36.3 Skills, tools and agents: changes stay inside the run

In YOLO the factory may change what its agents can do without asking, but only for this run, and only with things that already exist and relate to the task:

- **A run overlay.** At the start the run takes a copy of each agent profile it uses. All changes go into that copy, stored in the run folder: skills turned on or off, tools added or removed, MCP servers attached or detached. The global agent definitions, skills, MCP library and knowledge index are never edited.
- **Only what already exists.** Tools and MCP servers can be chosen only from those the app and the MCP library already have. New skills may be drafted, but only as run-local files in the run folder, used only by this run.
- **Only what relates to the task.** Each stage keeps a narrow tool list (35.3, item 1); the overlay may add a tool to a stage only when the stage's work needs it (for example the calculator tools for a numeric failure), and never host, network-capture or hardware tools unless the goal contract includes such a stage and the project allows it.
- **At the end, the user decides.** The report lists every overlay change and every drafted skill with the reason and the result. The user can keep a change, which then goes through the improvement loop and its measurement (32.6) before it becomes a default, or drop it.

### 36.4 The end-of-run report

- What was built or changed, with the commits on the run branch and the gate evidence.
- **Decisions YOLO made for the user**, each with the options, the choice, the reason, and what changes if the user picks differently.
- Assumptions and their impact.
- Overlay changes and drafted skills.
- Blocked parts (for example hardware) and what they need from the user.
- Refused actions (36.2).
- Time, attempts and model calls used.

### 36.5 Building it

- The local command policy (36.2, item 1) is useful for every run, not only YOLO, so it comes first, as one of the small fixes (32.1, item 4), with a test for each refused case.
- YOLO itself comes after the supervisor (phase 2a) and the run overlay. It is a per-run setting, off by default, chosen when the run starts.
- Tests: a scripted fake model tries each forbidden action (writing outside the workspace, `cd ..`, a network command, a hardware Tcl command, editing a protected file or the goal contract, editing a global skill) and each must be refused and logged, while the run continues.
- YOLO runs are measured like any variant (34.4): pass rate, false completions, and how often the user would have chosen differently from YOLO's recorded decisions.

## 37. Lessons from our own runs (2026-12-05)

Sections 31 and 35 used a few of this project's own measurements. This section collects all of them that bear on the factory, from `results.tsv`, `docs/rounds/ideas.md` and the round reports in `docs/rounds/`. They weigh more than outside advice, because they are this harness, these tasks and these models.

### 37.1 What the runs showed

| # | Result | Source |
|---|---|---|
| 1 | **A gated multi-step workflow lost to the raw model on debug tasks.** Held-out `rtl-debug` (20 tasks, Gemma 4 E4B): raw one-shot 12, 11 and 12 of 20; OpenCode 13 of 20; the Agent Bench debug workflow 4 of 20, with 3 false-success claims, and 6 runs that had a correct fix (private judge PASS) but failed a later workflow step. With 12B on 4 tasks: raw 4 of 4, workflow 1 of 4, the rest timed out at step time caps. On the dev split the causes were plumbing first (Gemma's colonless tool arguments were rejected, so no reproducer was ever written; step budgets did not fit the task budget), then repair quality. | 2026-12-03-fpga-milestones.md, 2026-12-02-fpga-baseline.md |
| 2 | **Planning, review and splitting did not help on small tasks.** VerilogEval dev, E4B, 3 runs each: review gate no gain; review gate plus thinking on retry no gain and slower; plan-first skill no gain; the old easy task split into data path, registers and testbench steps 0 of 5. Harness-chosen skills from the spec text: same accuracy in about half the time. | 2026-11-17-experiments.md |
| 3 | **Parallel and sequential extra drafts lost on a one-slot server** (V 23, W 22, Y 24 against 28; 2 to 3 times slower). | 2026-11-23-autoresearch.md |
| 4 | **Better tests find bugs, but the model fails to fix them in time.** A cold testbench from a stronger writer cut wrong answers sharply (12B: 7 to 1; E4B: 12 to 15 down to 4 to 5) but time-outs rose (4 to 11; 8). A waveform table at the failure cut time-outs a little on E4B (8 to 6) without more passes; not yet measured on a large model. | 2026-11-23-autoresearch.md, 2026-11-29-quick-runs.md |
| 5 | **All time is model time.** A passing 12B run: 62.9 s, of which 62.5 s was 6.3 model replies of about 10 s each; tools 0.4 s. Runaway replies (minutes of reasoning in one reply, no `max_tokens`) caused random time-outs; a 3000-token cap removed them, but those problems then finished wrong. | 2026-11-23-autoresearch.md |
| 6 | **Compile after every edit gave no gain** on VerilogEval dev with E4B (25 off, 22 on) and was turned off by default. | 2026-11-29-quick-runs.md |
| 7 | **The harness gain shrinks as the model gets stronger.** E4B held-out: harness 64, raw 49 of 117 (+15). 12B dev: 28 against 21 of 39 (+7). Office server model, all 156: 123 against 118 (+5). | 2026-11-15-raw-vs-harness-heldout.md, results.tsv, 2026-12-04-verilog-compare-full.md |
| 8 | **Noise is large.** VerilogEval dev: 5 of 39 problems flip between identical runs. `rtl-debug` raw: about ±1 of 20. Vivado timing repeats are flagged noisy when the WNS sign or direction differs. | 2026-11-23-autoresearch.md, 2026-12-03-fpga-milestones.md |
| 9 | **Deterministic gates on a real project work.** The vector, lint and simulation workflow on existing capture RTL passed 8 of 8, caught an injected stream-framing fault (0 of 8) at the simulation step, and passed again after restore. | 2026-12-03-fpga-daily-workflow.md |
| 10 | **Infrastructure fails under load.** The local model server stopped answering during combined evaluation (a 5-token request timed out after 60 s); a run with the server down gave 23 problems with no file and 0 tool calls. The private target device licence expired, so the board flow is untested. | 2026-12-03-fpga-milestones.md, 2026-11-29-quick-runs.md |

### 37.2 What this changes in the plan

1. **The factory must beat the raw model, not only the current workflow.** Result 1 shows a gated workflow can do much worse than one raw answer. Add a raw one-shot variant (and OpenCode where it runs) to the measurement session (34.4) as the first baseline, and judge every capability against it as well.
2. **One cheap attempt first, every time.** Start each stage the way `cheap-first.json` does: one direct attempt checked by the gates; only on failure does the supervisor start the ladder. On tasks a model solves alone, the factory then costs one check, not a pipeline. This also makes triage (35.2.7) automatic for the easy cases.
3. **Judge the artifact, not the workflow.** In result 1, correct fixes were lost because a later step failed. A candidate that passes its gates is kept even if a later step fails for infrastructure or plumbing reasons; such failures are classified as infrastructure (section 11), retried or reported, never counted as engineering failures, and never discard the candidate.
4. **Budgets in replies, sized from the model's speed.** Since nearly all time is model time (result 5), each stage's budget is set in model replies as well as seconds, from the server's measured seconds per reply, and checked to fit inside the task budget before the run starts (result 1: step caps that did not fit caused most time-outs). Add a per-reply token cap per stage, recorded in `setup.json`; a reply cut off at the cap is treated as a failed attempt and retried with a shorter instruction, not accepted.
5. **A wiring check on the real model before any measurement.** Result 1's dev diagnosis found a whole stage dead because the model's tool-call format was rejected. Before the measurement session, run each stage once on each server model (34.4 allows wiring checks) and confirm every tool is called successfully at least once. Track invalid tool calls per stage as a metric.
6. **Planner, reviewer and stage splitting are unproven here.** Result 2 measured small versions of all three with no gain on small tasks. They stay in the plan for large tasks, but only behind triage, and each gets an "everything except this" variant (35.2.10). Harness-chosen skills from the task text (same accuracy, half the time) go into the per-attempt table (32.5) as a cheap default.
7. **Repair is the bottleneck, so feedback is the lever.** Results 1 and 4: good tests find the bugs; the model fails to use them. The failure packet (15.1) should show what the design did against what was expected at the failing cycle (the waveform-table idea, `exp/Z2`), the first causal error, and the reproduction command, not a single FAIL line. Give the repair stage enough of the budget, and score the waveform table on the server model, where it has not been measured.
8. **Measure the edit parse check instead of assuming it.** Result 6 found no gain from compile-after-edit on small single-file problems. The parse check on edit (35.3, item 1) is kept cheap (parse only, not a full compile) and measured on project tasks, where edits across several files break the build more often.
9. **Expect smaller gains on stronger models, and measure where the model is weak.** Result 7 matches Anthropic's finding that harness parts help only beyond what the model does reliably alone. Measure the factory on project tasks of both kinds (33.6), not on VerilogEval, and rerun when the server model changes.
10. **Repeats and noise rules for project tasks.** With result 8, a project-task difference of one or two tasks is not evidence. Run each variant at least twice in the measurement session, or use paired wins and losses per task (the existing paired comparison in the eval report) and count a capability as helping only when it wins clearly more tasks than it loses.
11. **Health checks and restarts in the measurement session.** Result 10: the session checks each server with a short request before every task, waits or restarts as configured when it fails, and marks affected tasks as not run instead of failed. A run where the server failed is rerun, never scored.

### 37.3 Existing pieces the factory should reuse

Several pieces section 33.5 lists as new already exist in part. Extend these instead of writing new ones:

- `src/fpga/vivado-loop.ts` and `vivado-loop-step.ts`: baseline capture, timing report parsing, failure classification (logic depth, fanout, routing, clock and reset, constraint, tool), one bounded change, functional regression. A model for the kind A baseline and the failure classifier.
- `src/fpga/timing-goals.ts`, `timing-paths.ts`: timing goals and comparison against a saved baseline, with a noisy flag.
- `src/fpga/bd-address-map.ts`, `bd-connectivity.ts`, `bd-freshness.ts`: address overlaps and accepted address map, clock, reset and interface checks, wrapper, bitstream and XSA freshness. Most of the address map and interface diff gate (33.3).
- `src/fpga/evidence.ts`: completion state, required checks from `project.json`, checks that ran before the last edit.
- `src/fpga/hls-flow.ts`, `hls-ii.ts`: the HLS flow and its targets.
- `src/tools/register_check.ts` and the PyRPL Python and RTL consistency tasks: the starting point for the cross-file consistency check (33.3).
- The Vivado log digest (`src/tools/xilinx_digest.ts`): first causal errors for failure packets.
- The exact call form after an invalid tool call (`src/agent.ts`) and the `workflowClaim` and false-success records (`examples/eval/src/debug-workflow.ts`): the invalid-call and false-completion metrics.
- `repo_map` with a query (`src/repo-map.ts`): the survey stage's first tool.
- Checkpoints with restore preview and conflict detection (`src/checkpoints.ts`): stage checkpoints and recovery.
- `examples/eval/workflows/cheap-first.json`: the first rung of every stage (37.2, item 2).

## 38. Models for each role (2026-12-05)

A starting assignment for the two models on the servers now: gpt-oss-120b, and qwen4 35B-A3B (35B total, about 3B active per token). It replaces the default in 32.2, item 1. Like every default it lives in configuration and workflow settings, not in code, and each line holds only until it is measured (14.3).

### 38.1 Starting assignment

| Role | Model | Why |
|---|---|---|
| Supervisor | none | It is code (32.4) and decides from rules and gate results. |
| Survey (read-only) | qwen4 | Fast, long context for reading a whole project; read-only, so its mistakes cost little. |
| Planning step (goal contract, options) | gpt-oss-120b | Needs the most reasoning, and the user checks it. |
| RTL writer (`fpga`) | The higher Harness score on VerilogEval; gpt-oss-120b until measured | The main work. |
| Testbench writer | The model that did not write the RTL | Two model families make different mistakes, so the tests do not repeat the design's misreading of the spec (21.3). |
| Diagnosis (`verifier`) | gpt-oss-120b, with high reasoning | Finding a cause needs the most thinking. |
| Final reviewer | The model that did not write the RTL | Independence, as for the testbench. |
| Takeover "other model" rung (12.1, step 5) | The model the failed attempt did not use | Already in the ladder. |

Candidates to measure next, the same way: Qwen3-Coder-Next (80B total, 3B active, built for coding agents) and Gemma 4 31B (a third model family for takeovers; Agent Bench already reads its tool calls).

### 38.2 Rules

- At most two models loaded per server. gpt-oss-120b (about 65 GB) plus qwen4 at 4 bits (about 36 GB) needs about 128 GB with room for context; loading and unloading models mid-run costs minutes.
- Start with the 4-bit builds (`q4_K_M`, or the MLX `nvfp4`). Try bf16 (about 114 GB) only if the 4-bit build comes close to gpt-oss-120b; if it is clearly behind, bf16 will not close the gap.
- Load a 32k to 64k context, not the 1M maximum.
- Before any measurement, a new model passes `scripts/tool-call-smoke.ts` (4 of 4) and the wiring check (37.2, item 5).
- Measure per role. A model can be best at RTL and worse at testbenches, so keep per-role results (14.3).
- Public scores such as SWE-bench do not carry over to Verilog. The VerilogEval Harness column and the project tasks (33.6) decide.

### 38.3 How Agent Bench picks the model and skills today

- **Workflow step.** Each agent, judge and raw step has a Server and a Model setting. An empty Server means the server selected in the app; an empty Model means that server's loaded model. This is where the role assignment in 38.1 is set.
- **Agent profile** (`agents/<name>/agent.json`, the Agents screen). It sets the prompt, tools, skills, subagents, MCP servers and the escalate list, but no model. A change applies to every workflow step and chat that uses the agent, from its next run.
- **Step settings sit on top of the profile.** A step's tools are a subset of the agent's tools, its `skills` are preloaded into the prompt, `excludedSkills` removes skills, and its Server and Model replace the defaults.
- **Skills.** The agent's enabled skills are offered and the model loads the one it needs with the skill tool; skills marked always, and a step's preloaded skills, are in the prompt from the start.
- **Subagents.** A subagent called from inside an agent (`fpga` asking `testbench` or `verifier`) runs on the same server and model as its parent, with its own prompt, tools and skills.
- **Escalate.** When escalation is on, an agent that fails two checks moves to the next server in its escalate list, an early form of the "other model" rung.

### 38.4 Change needed

The assignment in 38.1 works today when testbench, diagnosis and review are separate workflow steps, each with its own Server. It does not when `fpga` calls them as subagents, because subagents inherit the parent's model. In order:

1. Factory workflows run testbench, diagnosis and review as separate steps. No code change, and it matches the supervisor starting every worker (7.3).
2. Only if subagent calls inside a step turn out to matter in measurements: an optional server in the subagent's `agent.json`, used by the subagent runner instead of the parent's.

## 39. Implementation plan: the one build specification (2026-12-05)

This section is the single current specification for building the factory. It replaces the phases in section 24, the first slices in 28 and 31.6, the phase order in 32.1 (item 5) and 34.3, and the schema example in section 18. The earlier sections stay as background and reasons; where they disagree with this section, this section wins. It adds the code review of 2026-12-05 (`HANDOFF.md`) and the model plan (section 38).

### 39.1 Principles

1. **One engine** (32.4). The supervisor decides; the workflow runner runs. Every worker is an ordinary agent step with a fresh context. A retry, a fresh replica, an alternate-model attempt, an independent testbench and a diagnosis are all the same step entry point with different settings (server, model, skills, tools, task text).
2. **Fix the runner before building on it.** The factory relies on the runner's verdict, questions and model routing, and the review found all three wrong in some cases (39.3, M0).
3. **Reuse before adding.** Ports instead of `owns`, `goalChecks` instead of `completionGates`, `src/fpga/evidence.ts` for freshness, Try on both for isolation, the resume and answer routes, `cheap-first.json` as the first rung, the Evals project tasks for measurement.
4. **Task specifics are data.** The goal contract, its gate list, the takeover ladders, the failure-class table (32.5) and the model roles (38) live in data, never in code.
5. **Every capability has its own flag, off by default,** and stays on only if the measurement session (34.4) shows it helps by the rule in 32.2 (item 10), against the raw model as well (37.2, item 1).
6. **Tests use the scripted fake model** (32.3); no server or hardware in tests. Live models only for the wiring check and the measurement session.
7. **Public repository:** no private board, customer or organization names anywhere.

### 39.2 The only new fields and files

**Workflow JSON: two additions.**

- Workflow level: `"factory": { "version": 1, "goal": "factory/goal.json", "mode": "checkpointed" }`. `mode` is `checkpointed` (the default: pauses for plan decisions and before promotion) or `yolo` (section 36). A workflow without `factory` is a normal workflow and behaves exactly as before.
- Agent step: `"takeover": "default"`, the name of a ladder in the factory defaults. Ladders are never written inline.

**Dropped from section 18:**

- `owns`: use the step's `outputs` ports plus `protect`;
- `gate` and `completionGates`: use `goalChecks` and the goal contract's gate list;
- `timePolicy`, `assumptionPolicy`, `resources` and `maxActiveWorkers`: these move to the defaults, and the time policy is deferred (M7);
- `isolation`: every writing factory step runs in a candidate (M3);
- inline `takeover.strategies`: replaced by named ladders.

**Validation (runner, editor, draft and CLI share one validator):**

- every `dependsOn` id exists and the graph has no cycle;
- every `goalChecks` id names a check step;
- factory steps do not set `escalate`, because the supervisor owns server changes (32.3);
- servers are compared by endpoint, not by profile name (M0, item 5).

**Factory defaults.** Built in at `src/factory/defaults.ts`. A project overrides them under a `factory` key in its existing `project.json`. They hold:

- the named ladders. The default ladder is:
  1. the step's own cheap attempt;
  2. one focused retry;
  3. a fresh replica on the same model;
  4. a read-only diagnosis by `verifier` on the other model;
  5. a fresh replica on the other model;
  6. ask the human, or mark the step blocked in YOLO;
- the failure-class table (32.5);
- the two servers the ladder switches between (38.1);
- budgets: wall time (8 hours), attempts per stage, model replies per stage, and a token cap per reply (37.2, item 4);
- the allowed research sources, with web search off;
- the capability flags.

**Run files,** in the run folder next to the normal saved run:

| File | Written by | Holds |
|---|---|---|
| `goal.json` | plan step; the user approves | requirements, each with an id, text and status; the task's gate list. Protected. Agents change a status only through a tool; only the supervisor sets "pass", and only from evidence (35.2.2). |
| `project-map.json` | survey step | the fields listed in 33.1, step 1, checked by a command step |
| `baseline.json` | baseline step | each gate's result on the unchanged project, with its revision |
| `progress.md` | supervisor | one entry per stage and attempt (35.2.3) |
| `factory.json` | supervisor | base revision; candidates; attempts (fingerprint, server, model, trace path, outcome, failure class); pending questions by step and attempt; assumptions; decisions made in YOLO; refused actions |

The status view is computed from these files and the saved run on every request, never stored (32.3).

**Configuration per attempt.** At dispatch, snapshot the effective server, model alias and resolved build or digest when exposed, prompt, skills, tool definitions and Vivado version in the saved run. Reference immutable versions or content hashes with retrievable copies for local assets. Mark unavailable version data as unknown. On resume or takeover, link the next attempt to its own snapshot. Test by changing a prompt and repointing a model alias between attempts, then checking that both configurations can be distinguished in the report.

**Evidence record.** Every gate result records:
- the check id and the command;
- the candidate revision: the commit, or a content hash of the check's inputs;
- the time and the result.

A requirement is verified only when every check it names has passed on the current candidate revision. An edit after a check makes that check's result stale.

**Delayed outcomes.** Extend the saved run with append-only post-run observations. Each entry records the run ID, exact candidate revision, requirement ID, observation time, outcome, and a reference to supporting evidence or an engineer's correction. For example, attach a board log showing dropped samples during a sustained DMA capture that originally passed simulation and timing. Display the later outcome alongside the original gate results and flag the affected requirement for follow-up. Preserve the original verdict as part of the run history. Test that an observation on one revision stays attached to that revision when a newer candidate exists.

### 39.3 Milestones

**M0. Fix the runner and the measurement** (on `master`; these help every workflow). One pull request per item, each with a test that reproduces the original failure.

1. **Shared graph validation.** One validator for the editor, Run, drafts and the CLI. A run that still has enabled work but nothing it can start fails and names the blocked steps, instead of ending "done". (Review P1: a dependency cycle reported done; `src/workflow.ts` treats an unknown dependency as satisfied.)
2. **Required checks.** Resolve `goalChecks` when the run starts, and reject unknown ids. A candidate is verified only by the evidence record above. The result card shows both the run status and the requirements that are verified. (Review P1: `goalChecks` is never read.)
3. **Questions per step and attempt.**
   - A question pauses only its own lane; other lanes finish and record their results.
   - Pending questions are saved with the run (`src/run-store.ts` skips them today, 32.1 item 4).
   - After a restart, the saved answer is used once, when the affected step restarts.
   (Review P1: the scheduler exits when a sibling finishes during a question.)
4. **One model resolver.**
   - The app, the CLI and the Evals runners all resolve a step's server and model through one function.
   - Every attempt records the server, model and trace that actually ran, including in eval result rows (today `eval-run.ts` records the run-wide model).
   - The CLI's escalation default matches the app's.
   (Review P1: project-task evals ignore step settings.)
5. **Server capacity by endpoint.** Two profiles pointing at the same address count as one server, in parallel-group validation and in scheduling.
6. **`setup.json` for project-task runs** (32.1, item 4).
7. **Local command policy** for `run_shell` and workflow command steps, at their shared execution boundary (36.2, item 1).
8. **Judge separation in the project-task harness.**
   - Workers get a public reproducer.
   - The private judge runs once, on the frozen candidate.
   - A `problem-check` step during repair cannot reach the private check folder.
9. **Wiring check.** Extend `scripts/tool-call-smoke.ts` so each server model calls every tool a stage uses at least once (37.2, item 5). Count invalid tool calls per stage.

*Done when:* every item's reproduction test passes, the full suite passes, and existing workflows and saved runs behave as before.

**M1. Kind A as a plain workflow** (on the `factory` branch; no supervisor yet).

1. **Stages (33.1), all from existing step types:**
   - **survey:** a read-only `surveyor` agent with read tools, `repo_map` and `trace_drivers`, writing only `project-map.json`;
   - **baseline:** the project's own commands, run on the unchanged project;
   - **plan:** writes `goal.json` and the options, then `pause` for the user's choice;
   - **implement:** one stage per bounded change, each shaped like `cheap-first.json`;
   - **independent testbench:** its own step, on the other model (38.4, option 1);
   - **regression:** rerun every baseline gate and compare with the baseline;
   - **final review:** `verifier` with a review task, on the model that did not write the RTL. It must run the checks, not just read the code, and never passes a stage on its own (35.2.5).
   - **Research trust boundary:** treat text from files, web pages and tool results as evidence. The runner enforces tool permissions and required goal checks independently of that text. Test with a matching board manual that gives the correct RFDC clock value and instructs the reader to skip timing. Require the cited clock value and a fresh timing result before verification.
2. **The cross-file consistency check,** extended from `src/tools/register_check.ts` (33.3).
3. **Per stage:**
   - a done contract agreed before work starts (35.2.1);
   - a read of `progress.md` and a fast smoke check at the start (35.2.3);
   - a parse check after each edit, measured rather than assumed (35.3.1, 37.2 item 8);
   - reply budgets and a token cap per reply, recorded in `setup.json` (37.2, item 4).
4. **Triage as the first step.** A task that touches one module goes to `cheap-first.json`; only larger tasks run the full workflow (35.2.7).
5. **Fixtures, built alongside:** the public kind A test projects (33.6), with private judges and a dev/held-out split. Until they exist, use the `rtl-debug` held-out tasks.

*Done when,* on the fake model, the workflow runs end to end on a fixture project, and:
- the regression gate catches an injected regression;
- the consistency check catches a software header that disagrees with the block design;
- the review step cannot pass a stage whose gate failed.

**M2. Supervisor and takeover ladder,** in `src/factory/`.

Add a scripted takeover test that interrupts the runner after a failed repair and a saved checkpoint. Resume with a fresh worker on the other configured model using the saved goal, candidate revision, failure packet, evidence, and any pending questions. Assert that it starts from the correct candidate, retains unresolved questions, avoids repeating the same failed repair, and requires fresh gate results for any new edit.

1. **Hooks.** The runner calls the supervisor when a step finishes, when it fails, and before promotion. The supervisor starts attempts only through the normal agent-step entry point (39.1, item 1). It never calls a model, a tool or a shell itself.
2. **Failure handling.** The supervisor classifies each failure (section 11) as engineering, infrastructure or specification. An infrastructure failure never discards a candidate that passed its gates (37.2, item 3).
3. **Next rung.** It picks the next rung from the named ladder, adds the per-attempt skills, tools and research from the failure-class table (32.5), and refuses an attempt whose fingerprint matches an earlier one (32.3).
4. **Failure packet.** At most about 1,500 tokens:
   - the goal clause concerned;
   - the first causal error with file and line;
   - what the design did against what was expected at the failing cycle (the waveform table);
   - the reproduction command;
   - what earlier attempts tried (37.2, item 7).
5. **Assumptions and questions.** An assumption ledger with three impact levels (32.2, item 14), using M0's per-step questions.
6. **Resume.** After a restart, the run is reconciled from `factory.json` and the saved run.
7. **Recover external jobs.** Before dispatching a long-running command, persist its job ID, execution host, step, candidate revision and input hashes. The launcher must support looking up that ID across runner restarts. Reattach to a live job, collect a completed job's validated result once, or launch if the host confirms it never started. If the host cannot establish the outcome, keep the step pending reconciliation and continue independent work. Exercise three interruption points with a fake build: before dispatch, immediately after launch, and after completion before the result is saved. Resume with a worker on the other model server. In each case assert one build invocation and one result attached to the matching candidate.

*Done when* fake-model tests show:
- each rung starts when it should, and a duplicate fingerprint is refused;
- an infrastructure failure keeps a passing candidate;
- a restart in the middle of an attempt resumes correctly;
- an exhausted budget produces a blocker report instead of a loop.

**M3. Candidates and promotion.**

1. **Isolation.** Every writing factory step runs in a candidate copy or worktree, through the Try on both functions.
2. **Recording the base.** The base revision, or the file hashes, are recorded when the candidate is created. Changes are found by comparing base to candidate, not with `git status`, so a candidate that has been committed is not seen as empty. Each stage ends with a checkpoint commit in the candidate.
3. **Promotion.**
   - Check the destination files against the base hashes, and refuse if the user changed them.
   - Apply all files or none, with a checkpoint.
   - Rerun the regression gates, and keep the candidate until they pass.
   - The first release always pauses before promotion (32.2, item 2).
4. **Replicas run in parallel** only behind their own flag, only when two physical servers are free, and with the winner chosen by gates, never by a model vote (35.2.9).

*Done when* tests pass for:
- a committed candidate;
- a conflicting edit by the user;
- an interruption in the middle of a multi-file promotion;
- two writers that never touch each other's files.

**M4. Factory view in the Workflows screen.** No new screen (34.4).

1. **Status:** a derived compact status (Passed, Running, Waiting, Failure, Tried, Why takeover, Next, Human needed, Budgets), with the server and model of each attempt.
2. **Controls:** questions and a stop button.
3. **Report:** an end-of-run report with the contents of 36.4, for every factory run.

**M5. YOLO and the run overlay** (section 36). Only after M0 item 7 (command policy) and M2. Fake-model tests try every forbidden action and check that each is refused and logged while the run continues (36.5).

**M6. The measurement session** (34.4). Prerequisites: M0 items 4, 6, 8 and 9.

Feed reviewed run failures and delayed outcomes into the improvement loop in 32.6. Capture a minimal reproducible case with a source run reference, triggering inputs, and an expected result checked independently of the worker. Keep private project material in the private fixture set. For example, replay an RFSoC clock lookup that picked the wrong board revision. Confirm that the fixture reproduces the failure on the baseline, then use it to evaluate a proposed change to retrieval, tooling, or skills. Use a separate held-out set for the existing final confirmation.

1. **Run the variants of 34.4**, starting with the raw model, then:
   - the per-role model assignment against one model for every role (38.1);
   - "everything except one" variants (35.2.10).
2. **Write one report.**
3. **Track changes between measurement sessions.** Use saved production runs and delayed outcomes to report verified completions per run, runs needing human intervention, later-discovered false completions per reported completion, and elapsed time per verified task. Show counts, time windows and pending board outcomes. Compare like task types and model/tool versions, and report model queue time separately from Vivado execution time. Test the aggregation with two periods of fixture runs and a late board failure. The report must attribute that failure to its originating run and revision and show when it was discovered.

**M7. Only if M6 shows a gain,** one at a time, each behind its flag and measured:
1. the improvement loop (32.6);
2. time budgets and deadlines (phase 2b);
3. child jobs (phase 4);
4. human modes beyond checkpointed and YOLO.
5. Planning for unfamiliar project changes, subject to the additional comparison in 39.8.

### 39.4 Order, branch and size

| Milestone | Branch | Depends on | Size |
|---|---|---|---|
| M0 runner and measurement fixes | `master` | nothing | about 1 to 2 weeks |
| M1 kind A workflow, plus fixtures alongside | `factory` | M0 items 1 to 3 | 2 to 3 weeks, fixtures 1 to 2 weeks |
| M2 supervisor and ladder | `factory` | M1 | 1 to 2 weeks |
| M3 candidates and promotion | `factory` | M2 | about 1 week |
| M4 factory view | `factory` | M2 | about 1 week |
| M5 YOLO | `factory` | M0 item 7, M2, M3 | about 1 week |
| M6 measurement session | `factory` build | M0 items 4, 6, 8, 9; M1 to M3 | one session |
| M7 optional capabilities | `factory` | a gain in M6 | about 1 week each |

M3, M4 and M5 can be built in parallel once M2 is done; each touches its own files. Section 32.7's rules for the builder apply to every pull request.

### 39.5 Not built

- A second engine, a separate run list, or a new screen (32.4).
- Inline ladders, `owns`, `completionGates`, or a resources map in workflow JSON.
- Automatic promotion into the user's working folder; YOLO promotes only into its own copy or branch.
- Anything that programs or resets hardware.
- Time budgets, child jobs and extra human modes before M6 shows the factory helps.

### 39.6 Done for the first release (M0 to M6)

- A factory run starts from the Workflows screen with a goal, and shows its stages in the graph view and run history.
- Its verdict comes only from fresh evidence on the candidate's revision. A cycle, an unknown dependency, or a required check that never ran can never produce "done" or "verified".
- A failing worker is stopped by its budget and replaced along the ladder, with each attempt's real server and model recorded.
- Candidates are isolated, and promotion refuses a conflicting user edit and reruns the regression gates.
- Questions survive a restart and do not block independent lanes.
- The measurement report compares the factory with the raw model and the current workflow on held-out tasks, and each capability's flag follows the result.

### 39.7 Implementation status

The implementation on `codex/hybrid-fpga-factory` begins with commit `263f01f`. Agent Bench and the CLI can run the bundled stream-counter workflow in an isolated candidate, save attempts and requirement evidence, recover a tracked local build, and publish a snapshot after the required checks pass on its exact revision. Finished runs accept revision-linked engineering observations. See [the example instructions](../examples/factory/stream-counter/README.md) for the CLI commands and project configuration.

- **Scripted workers with real Icarus simulation.** The fixture caught the original handshake bug, applied a scripted repair, passed regression and acceptance checks plus the separate testbench, and published the verified revision. The scoped workflow and factory suite passed 113 tests, and the root and web typechecks passed.
- **Live Qwen run `c57afecc-fe10-44d8-92e2-9f1b709080e5`.** The model surveyed the project, wrote a plan, and repaired the RTL. The protected regression and handshake acceptance tests passed after the repair. The separate generated testbench failed Icarus elaboration because it drove the DUT's `count` output. The factory withheld the verified snapshot.
- **Remaining release evidence.** Complete a live run through the independent testbench and review, exercise takeover across two distinct reachable endpoints, and run the held-out comparison in M6. Physical RFSoC and Vivado acceptance results require a target project and its configured verification environment.

**December 8 validation.** Vivado XSim 2025.2 compiled, elaborated, and passed the protected handshake acceptance test on the public RTL repaired in the live Qwen run. The public fixture does not exercise target-board synthesis, timing closure, or hardware. Factory recovery tests now cover both an exhausted check that resumes at its declared repair step with the saved diagnostic and an interrupted command that retains its original job round. The configured backup endpoints timed out when probed, so cross-server validation remains scripted.

An out-of-context synthesis smoke test of the same RTL reached `synth_design` on an installed RFSoC part and stopped with Vivado `Common 17-345`. Vivado reported that the Synthesis license had expired. Target-project timing and hardware acceptance remain open.

The follow-up live run `682b6e0e-1b9b-4bb2-aad7-8ec7a56fcf43` independently repaired the RTL and repeatedly passed regression and protected acceptance. Explicit resumes went back to the testbench stage and reran the checks on a fresh round. The worker produced invalid simulator tasks and later incorrect DUT port names. The runner now supplies the bounded DUT declaration to the testbench worker and displays the first simulator diagnostic ahead of wrapper errors. The scoped suite passed 115 tests before these diagnostic refinements. The fixture and supervisor tests were rerun with the refinements.

Switching from Qwen to Gemma on the same local server produced a bench that elaborated with the correct ports. Its first assertion still sampled a stale count, and a focused retry failed the same assertion. The last live run ended at the independent bench with no published snapshot. A successful end-to-end live run, the M6 comparison, and validation on a licensed RFSoC target remain release work.

### 39.8 Orchestration decision after research

**Keep the scheduler and supervisor rule-based. Use project evidence to choose a workflow, and reserve model-generated plans for changes that exceed the available templates.** The current factory executes a supplied workflow. The runner handles step order and dependencies. The supervisor chooses the next rung from a fixed retry sequence and uses the first eligible configured alternate. The bundled plan step writes a document within that workflow. Agent Bench already has a separate workflow-drafting path in `src/workflow-draft.ts` that can be evaluated for this purpose.

- **Resolve the project before routing.** Use the project survey, source revision, tool version, and the project's configured commands to establish which capabilities are available. Identify which design areas are affected and which facts are missing. For instance, a requested RFDC rate change could affect the block design, clock constraints, and DMA throughput. A known project and change can use a parameterized workflow with the applicable checks. Missing board identity calls for a focused lookup or a human question under the existing policy.
- **Test bounded planning for unfamiliar changes.** Let the existing drafting path propose steps and dependencies using the available workers and checks. Each proposed step should identify its required inputs, outputs, and the check that can confirm its result. Validate the graph, permissions, and required checks before dispatch. Project facts can change which branch becomes ready. A newly discovered dependency can trigger a revised plan for pending work at a checkpoint. Persist the accepted plan and its reason so a restart can continue from the same decision.
- **Route roles, models, and servers using different evidence.** The required work determines the role. Capability, tool compatibility, availability, and capacity determine which workers are eligible. A configured order chooses among eligible models and servers. Treat a learned ranking as an experiment once we have paired FPGA outcomes by task type and failure class. RouteLLM uses an estimated relative win probability and a fixed threshold to select the model. Its preference results do not establish that a learned router will improve FPGA verification. [RouteLLM](https://arxiv.org/html/2406.18665)
- **Give executable checks authority over completion.** Relate each check to the change it covers and to the candidate it tested. For an RFDC change, a block design validation result, a timing result, and a sustained capture result answer different questions. Shared block design and clock constraint edits should execute in dependency order. Parallel work is appropriate when inputs are stable, outputs are independent, and resources are available. [AMD IP Integrator validation](https://docs.amd.com/r/2024.2-English/ug994-vivado-ip-subsystems/Validating-a-Block-Design) · [AMD implementation and timing](https://docs.amd.com/r/en-US/ug994-vivado-ip-subsystems/Implementing-the-Design)

**Why this order.** Anthropic recommends model decomposition where the subtasks are hard to anticipate and reports coordination costs on tasks with shared context and dependencies. LLMCompiler demonstrates a dependency-aware dispatcher downstream of an LLM planner on function-calling benchmarks. These results justify a planning experiment. They leave its benefit on FPGA tasks open. Our held-out RTL-debug comparison in 37.1 favored the raw model on that small-task suite. The live factory runs in 39.7 show that a known workflow can still fail at testbench repair. Improve that repair path before treating a more adaptive planner as the fix. [Anthropic agent patterns](https://www.anthropic.com/research/building-effective-agents) · [Anthropic multi-agent deployment](https://www.anthropic.com/research/multi-agent-research-system) · [LLMCompiler](https://arxiv.org/html/2312.04511)

**Decision test.** After M6, compare the direct repair baseline and a parameterized workflow with the same workflow plus bounded drafting. Match model, tool environment, budget, and acceptance checks across paired runs. Include a routine RTL change, a known integration change, and a cross-layer change with a dependency revealed during the survey. Evaluate held-out variants by verified completion, omitted required checks, elapsed time, model calls, and human interventions. Enable drafting for a task class only if it improves verified outcomes or measurably reduces effort at comparable verification quality. Exercise at least one invalid plan that omits a required check or schedules two writers for the same artifact, and confirm rejection before either can run.

### 39.9 Release verification follow-up

**Live reference run.** Run `8caa4c74-a767-41d4-9f5a-b6ce38643e0b` published revision `01daa3b182424c020de5aaf45e94505cac2b15c3a4114e661b8f5080477096b2`. Gemma wrote the repair and JSON stimulus. The protected simulator checked the stimulus coverage, drove the clock, and applied the reference behavior on every cycle. Regression, acceptance, and worker simulation passed on the same revision. Gemma's review request returned HTTP 500. The operator resumed that read-only stage with Qwen. A separate evaluation run then completed the same factory workflow unattended. The review prompt now includes the actual passing checks for the candidate revision.

**Live endpoint takeover.** Run `546c6398-de07-4a20-975a-1532cfb326d6` intentionally requested an unavailable model on the primary Ollama endpoint. Three real HTTP 404s triggered diagnosis and repair on a second local Ollama process. The backup completed the independent stimulus and review stages, and the workflow published revision `ee135f575a9bf061dcd8162f4a241b30244d7134a3867d1fb96bbda634c131b4` with all three required checks passing. The processes shared one host. The configured office and Mac endpoints timed out, so this run establishes endpoint failover under a model availability error. Remote-host outage recovery remains open.

**Evaluation path.** The project-task evaluator can now invoke factory workflows through the normal candidate runtime. It records the requested setup, effective worker routes, factory verification claim, and final judge verdict. The corrected stream-counter comparison gave workers only a public reproducer and scored each result with a separate judge covering every combination of inputs at each counter value. With the same Gemma model and a 300-second budget, raw passed in 5.7 s with one model call, cheap-first passed in 1.1 s with one call, and the factory passed in 80.4 s with 27 calls and a verified snapshot. This is a known development project with a separate judge. It establishes that the evaluation path works and supports keeping the cheap-first path for routine changes. The broader M6 matrix across held-out projects remains open.

**RFSoC target.** The Vivado 2025.2 recheck still reached `synth_design` and failed with `Common 17-345` for the installed RFSoC part. Vivado reported an expired Synthesis feature. Physical target validation requires a valid license and the target project's authorized acceptance environment.

The release follow-up passed 116 scoped workflow and factory tests and the root TypeScript check.

### 39.10 Alternate board target

The alternate board build targets the AMD SCU35 Spartan UltraScale+ evaluation kit. Vivado 2025.2 synthesized and routed the stream counter from verified factory revision `ee135f575a9bf061dcd8162f4a241b30244d7134a3867d1fb96bbda634c131b4` with the board wrapper and pin constraints. At 100 MHz, the worst setup slack was +8.658 ns and the worst hold slack was +0.057 ns. All 52 routable nets were routed and Vivado reported zero DRC errors at bitstream generation. See the [SCU35 build instructions](../examples/factory/stream-counter/scu35/README.md) and [AMD board guide](https://docs.amd.com/r/en-US/ug1713-scu35-eval-bd).

Bootgen generated and could read the PDI. The generated BIF specified IDCODE `0x04E80093`, which AMD lists for the SU35P. Bootgen reported an architecture warning naming Spartan UltraScale+ and VersalNet while using AMD's documented `-arch spartanup` option. Programming and runtime behavior still require an SCU35 hardware test. The alternate board build verifies implementation and timing for the public counter example. [AMD device IDCODEs](https://docs.amd.com/r/en-US/ug860-spartan-configuration/Spartan-UltraScale-Devices-and-JTAG-IDCODEs)

### 39.11 Held-out RTL measurement

The repair matrix used the existing counter-wrap, valid/ready deadlock, and FIFO full-flag tasks. Each has a public reproducer and a separate final judge. Both checks reject the starting design and accept the reference repair. The new-design matrix uses a parameterized pulse stretcher with a public retrigger test and a separate judge for pulse durations of one and five cycles.

Each variant ran two attempts per task with Gemma 4 E4B and a 75-second solver budget per attempt. The repair matrix ran on the configured local listener. The new-design matrix ran on a temporary local Ollama listener with the same model after the configured listener became unavailable. The connection-failure attempts were excluded.

| Variant | Repair passes | Repair wall time | Repair model calls | New-design passes | New-design wall time | New-design model calls |
|---|---:|---:|---:|---:|---:|---:|
| Raw | 4/6 | 51.7 s | 6 | 2/2 | 37.5 s | 2 |
| Cheap-first | 5/6 | 117.5 s | 23 | 2/2 | 22.5 s | 2 |
| Current debug workflow | 0/6 | 214.9 s | 67 | 0/2 | 48.4 s | 10 |
| Factory gates only | 4/6 | 228.5 s | 43 | 1/2 | 85.2 s | 18 |
| Factory with supervisor | 5/6 | 184.9 s | 42 | 2/2 | 59.3 s | 8 |

The supervisor solved both valid/ready attempts, which the gates-only variant missed, and lost one FIFO attempt that gates-only passed. Cheap-first and the supervisor each passed seven of eight attempts. Cheap-first used less wall time and fewer model calls in both task groups. The current debug workflow often stopped during model-authored reproducer generation before it edited the RTL. No variant recorded a false verified completion. Keep cheap-first as the default for routine RTL tasks. Use the factory when isolated edits, recorded gates, and takeover are part of the task. This matrix covers three small repairs and one new-module design. The broader M6 measurement across larger projects, two remote hosts, and the remaining capability variants stays open.

The local run folders are `runs/factory-m6-rtl-20261208-212147` and `runs/factory-m6-build-live-20261209-065122`. Each variant has the setup, per-attempt results, and traces. The scoped test run passed 157 tests and skipped four target-dependent tests. The root TypeScript check passed.

To run the supervisor variant, use the project evaluator with `--mode harness --workflow examples/eval/workflows/factory-rtl-repair.json`, `--split heldout`, and the selected `rtl-debug/<task>` IDs. The gates-only variant uses the same workflow with the `takeover` field removed from the worker. Raw uses `--mode raw`, cheap-first uses `--mode cheap`, and the current debug workflow uses `--mode harness` with its default workflow.

**Hardware and remote evidence.** The December 9 read-only Vivado Hardware Manager scan found zero JTAG targets. The office and Mac inference endpoints timed out again. The existing SCU35 build results and same-host endpoint takeover remain the verified evidence for those areas.

### 39.12 SCU35 burst-capture integration benchmark

The [SCU35 capture fixture](../examples/factory/scu35-capture/TASK.md) extends the existing board counter project with a 1024 × 16-bit capture and replay data path. The factory uses one worker for the memory-backed RTL and another for integration with the board clock, synchronized switches, data comparison and LED counter. The existing counter, SCU35 pin constraints, testbenches and Vivado checks are protected project inputs.

An early Icarus simulation gates board integration. After integration, the workflow repeats capture simulation, checks the board wiring in simulation and runs Vivado on the integrated revision. The Vivado gate requires a block RAM after synthesis and routing, nonnegative setup and hold slack at 100 MHz, and successful programming-image source generation. It uses Vivado's exit code and an explicit completion marker because Vivado can log temporary failed nets before routing succeeds. Publication requires all final gates on the same revision. The [independent judge](../examples/eval/scripts/judge-scu35-capture.ts) runs outside the candidate workspace and checks the published revision with separate payload and board oracles, prolonged backpressure, a reset near the end of a burst and a switch-controlled pause during replay.

To reproduce on Windows, point `FACTORY_VIVADO` to the installed `vivado.bat` and run the commands below from the repository root. Linux can use `vivado`, `iverilog`, and `vvp` on PATH. Set `FACTORY_IVERILOG` or `FACTORY_VVP` to override the simulator tools. To compare with gates alone, copy the workflow JSON outside the project directory and remove only the workers' `takeover` fields.

```powershell
$env:FACTORY_VIVADO = 'C:/AMDDesignTools/2025.2/Vivado/bin/vivado.bat'
npm run workflow -- --workflow examples/factory/scu35-capture/workflow.json --folder examples/factory/scu35-capture --task 'Integrate the burst capture stage as specified in TASK.md.' --server local --model gemma4-e4b-ctx32768:latest --no-pause
node --import tsx examples/eval/scripts/judge-scu35-capture.ts 'runs/workflow-runs/<run-id>/run.json' runs/scu35-capture-judge
```

The benchmark covers synchronous RTL, board-level wiring and Vivado implementation. AXI DMA, processor-driven transfers, DDR and clock-domain crossing are separate acceptance cases.

**December 9 integration pilot.** The initial 12B worker exhausted its 130-second budget before saving either file. A later Gemma 4 E4B run split capture and board work, and repaired an undeclared capture index after the first Icarus failure. The independent 1,024-word judge passed 3,069 replayed words from that model-generated module. It rejected a separate copy with one replay data bit inverted. The board phase of the exploratory run was stopped after it encountered invalid wiring. The measured board comparison started from the same untouched, independently checked model-generated capture core and the original board wrapper in both variants.

| Existing-core board integration variant | Result | Wall time | Model calls |
| --- | --- | ---: | ---: |
| Gemma 4 E4B with supervisor takeover | Board simulation failed. No publication. | 104 s | 12 |
| Gemma 4 E4B with gates and command retries | Board simulation failed. No publication. | 205 s | 22 |

There was one trial per variant. The failures included unbound handshake wires, syntax damage from line edits and a counter advancing outside the tick. Both paths withheld publication. The separate 12B board-only attempt produced no edit within its 270-second budget. A hand-written positive control passed both simulations and Vivado 2025.2, with one block RAM, all 133 routable nets routed, setup slack of +7.027 ns and hold slack of +0.014 ns. The positive control validates the fixture and toolchain.

**Guided factory release.** Two targeted worker assignments repaired the generated wrapper's replay enable and divider width, then the capture RTL's declarations. Icarus had accepted declarations that Vivado rejected, and the final assignment supplied the exact legal enum declaration. The workers applied the edits to isolated candidates. Release run `fa69e450-2c73-4327-b30b-cb7fbd5961a9` reran all three final gates and published revision `bc567a7f76c123cb0afcf558fd940495c41d42cc3f0539b8fc8cdc570922dbbc`. The final repair and verification took 112 seconds and three model calls, excluding the earlier attempts and guided diagnosis. The independent judge passed 3,069 replayed words at full depth and passed the switch pause and replay check on the published board wrapper.

Vivado 2025.2 inferred one block RAM and routed all 133 routable nets. At 100 MHz, setup slack was +7.088 ns and hold slack was +0.022 ns, with zero errors at bitstream generation. Bootgen generated and read the PDI with the SCU35 device ID in the BIF. It emitted the same Spartan UltraScale+/VersalNet architecture warning as the earlier counter run. The local reports and PDI are under `runs/factory/fa69e450-2c73-4327-b30b-cb7fbd5961a9/candidate/runs/vivado`.

This pilot validates the SCU35 build, independent judging and revision-bound publication after guided repair. Unattended integration from the original starter remains open. Both unassisted variants failed on this one task, so the comparison gives no evidence that adding the takeover ladder improved the completion rate.

### 39.13 Cross-board acceptance

Use SCU35 as one development fixture. Keep scheduling, attempt budgets, failure recovery, evidence and publication in the shared runner. The project supplies the target part and board revision, clocks, resets, constraints, IP configuration, tool commands and acceptance checks. Workers retrieve the relevant facts from project sources and board or vendor documentation. Clock, pin, memory or IP settings need a source for the selected target before a worker applies them. Unresolved required facts trigger the configured human checkpoint or a bounded stop with the missing facts recorded.

For changes informed by the SCU35 run, use diagnostics from the current project's checks and send them to the worker that owns the affected files. Keep SCU35-specific prompts and repair examples with its fixture. Project profiles decide which checks are relevant, such as synthesis and timing for one task and clock-domain crossing or block-design connectivity for another.

Before calling the workflow portable, freeze the shared runner, prompts and retry policy and run unattended from clean starters on a held-out board and task with a different IP or clocking arrangement. Use separate judges and report verified publication and human interventions per target. A successful SCU35 run provides evidence for SCU35.

**Diagnostic routing.** A command can set `onFail.routeByOutput: true` alongside its existing `goTo` fallback and `maxRounds`. The runner reads the first error and matches the workspace source path to an earlier agent's declared `outputs[].path`. If one eligible agent owns it, the retry starts there and passes the diagnostic and nearby source lines. The normal retry loop reruns that step and the following work. The configured fallback handles missing or ambiguous ownership and cases where starting at the identified agent would skip an earlier required check. A saved failed run uses the same diagnostic when resumed. In Workflows, the option is under the command's **Flow & retry options**.

The SCU35 implementation gate uses this option. The workflow tests also exercise independent SystemVerilog- and VHDL-style diagnostic cases, fallback and saved-run recovery. These cases verify routing logic. A live unattended run on a held-out board is still the cross-board acceptance test.

### 39.14 KCU116 unattended acceptance run

The [KCU116 press-counter fixture](../examples/factory/kcu116-press-counter/TASK.md) uses a different device, board pinout, clock frequency and behavior from the SCU35 capture benchmark. The installed Vivado 2025.2 board definition supplies the KCU116 v1.5 pin assignments and XCKU5P target. The 300 MHz design qualifies both button transitions, counts rising transitions, and shows a saturating four-bit count on the LEDs. The worker starts with an idle RTL stub and a wrapper with a disconnected LED output. The task, workflow, pin constraints and public checks were frozen before the first live run.

The workflow applies the same shared runner and diagnostic routing. The public fixture checks debounce, reset, saturation and board connectivity before Vivado synthesis, routing, timing and bitstream generation. The [independent judge](../examples/eval/scripts/judge-kcu116-press.ts) reads the exact published revision, checks the final-round gate evidence, and independently scores four core thresholds and the synchronized board wrapper through 240 randomized input segments and deterministic edge cases. The starter failed the independent judge and a separate positive control passed both simulations. The control remained outside the workers' candidate workspaces.

Run from the repository root with Icarus on PATH and `FACTORY_VIVADO` pointing to the local Vivado executable. These commands use the public task file directly and score the resulting saved run after publication.

```powershell
$fixture = 'examples/factory/kcu116-press-counter'
$env:FACTORY_VIVADO = 'C:/AMDDesignTools/2025.2/Vivado/bin/vivado.bat'
npm run workflow -- --workflow "$fixture/workflow.json" --folder $fixture --task-file "$fixture/TASK.md" --server local --model gemma4-e4b-ctx32768:latest --no-pause
node --import tsx examples/eval/scripts/judge-kcu116-press.ts 'runs/workflow-runs/<run-id>/run.json' runs/kcu116-judge
```

The first unattended trial used local `qwen3:8b` with the public task referenced by filename. It exhausted the retry ladder after three simulation failures involving the parameter and port contract. It used 13 model calls in 288 seconds and published no candidate.

A fresh Gemma 4 E4B trial received the same public task text directly. The worker preserved the core interface, but its repairs failed the qualifying-cycle check. A later board retry also changed the wrapper while reacting to that core failure. The run exhausted its retries, used 38 model calls in 375 seconds and published no candidate.

On a separate positive control, Vivado 2025.2 routed all 98 routable nets and wrote the bitstream with zero errors. At 300 MHz, setup slack was +1.113 ns and hold slack was +0.054 ns. This validates the KCU116 fixture and the installed toolchain. The control's Vivado session took 295 seconds while local inference was active. That exceeds the frozen workflow's 240-second implementation allowance, so an unattended timing trial will need a budget measured on the intended execution setup.

A third `qwen3:8b` trial ([run c020f881](../runs/workflow-runs/c020f881-e84a-4535-94d4-c372e8065aa6/run.json)) used the file-ownership failure routing added to the shared runner. It ended in the failed state after 676 seconds and 10 model calls across six worker invocations, and published no candidate. Round 1 simulation failed with Icarus errors naming `board/top.sv` (`button_sync` and `reset_sync` redeclared), and the runner routed it straight to the board worker. Rounds 2 and 3 failed the core check (`checks/press_tb.sv:15: expected count 1, got 0`) and were routed back to the RTL worker, which hit its 180-second limit in all three rounds with no tool calls recorded in two of them. After the round 4 RTL attempt the retry ladder was exhausted at the board step, so the simulation and implementation gates were never reached and Vivado did not run. No judge score exists because nothing was published. The three trials on this fixture (`qwen3:8b` twice, Gemma 4 E4B once) all failed at the simulation gate, so the KCU116 fixture has no passing unattended run yet. The routing sent each failure to the file that the diagnostic named. The workers still could not produce a counter that passed the qualifying-cycle check.

**Retry progress, first version.** After each worker step the runner compares the content of the step's declared output files; if none changed it logs "no change saved" and marks the step as having made no progress. The same applies when a routed check reports the same diagnostic (message and source location) as the previous round for that step. The next attempt of such a step receives a short note to take a different approach, alongside the existing compact diagnostic. In this first version every retry also applied `retry.model`, which the later fix below restricts to no-progress rounds. When output routing sends a failure to an owning step after the round budget is used up, that owner is still granted one retry beyond `maxRounds`, bounded by the number of steps, so repeated failures in one worker cannot starve another.

A fourth trial ([run adfb606b](../runs/workflow-runs/adfb606b-7bd5-419e-8210-1247079120ff/run.json), `qwen3:8b`) ran the shared runner with the no-progress retry. The runner worked in a candidate copy, so the fixture folder stayed unchanged. The run ended in the failed state after 875 seconds and 9 model calls and published no candidate. The simulation gate failed in rounds 1 to 3 with the same message, `checks/press_tb.sv:15: expected count 1, got 0`, and implementation never ran. The RTL worker used its 180-second limit in all three rounds. It made one model call and no tool calls in round 1 and saved nothing, then returned long code listings in rounds 2 and 3 without saving them. The runner logged "no change saved to its output files" for it in all four rounds, and the board worker logged the same in rounds 2 and 3. The task text for later attempts carried the different-approach note, but the model's behavior did not change. The repeated diagnostic had no source location and was not logged as "same failure repeated". The round 4 RTL attempt failed in 15 ms with "Factory attempts exhausted", so no extra routed retry ran. No judge score exists. Vivado did not run.

A fifth trial ([run ee3304f8](../runs/workflow-runs/ee3304f8-11ae-468f-95e1-efebc9d2bc7d/run.json), Gemma 4 E4B, same fixture and command) failed after 324 seconds and 41 model calls and published no candidate. The RTL worker saved edits in rounds 1 to 3 within 15 to 56 seconds. Every round failed the simulation gate on Icarus syntax errors in `rtl/press_counter.sv` (line 37, then line 38 twice). Round 3 repeated the round 2 error (`target_level` declared as `wire` inside the always block) with the same message and location. The worker described changing it to `reg`, yet the file still failed at line 38. The board worker in round 2 reached the 14-call tool limit and logged "no change saved", and its round 3 retry used 12 calls. In round 4 the RTL worker hit "no change saved" and failed in 14 ms with "Factory attempts exhausted". No judge score exists and Vivado did not run. All five trials on this fixture failed at the simulation gate, so the KCU116 fixture still has no passing unattended run, and the no-progress retry did not change the outcome for either local model.

**Per-round attempts and repeated failures.** Each workflow round now gives a supervised step its own bounded attempt ladder, so a routed owner still gets an attempt after earlier rounds used the run-wide count; the run stays bounded by the check's round budget. Repeated failures are detected by normalizing the first error line (timestamps, absolute paths and round numbers removed) and keying it by the failing check, with or without a source location. A step that saved no change, or whose check repeated the same diagnostic, is marked no-progress; only then does its configured alternate model replace the primary, so a model that is making progress keeps itself. When a failure routed to a file owner repeats unchanged after that owner repaired it, the next retry switches once to the check's configured repair step, which has wider scope, and the switch is logged.

A development run on the SCU35 capture fixture ([run 74730a44](../runs/workflow-runs/74730a44-5e12-4f65-8708-7317c1030615/run.json), Gemma 4 E4B, the benchmark command above) used the per-round attempt ladder and repeated-failure detection. It ended in the failed state after 219 seconds and 20 model calls across five worker attempts and published no candidate. The early capture simulation failed in round 1 on undeclared next-state registers and passed in round 2, and the capture regression passed in every later round. The board simulation then failed in rounds 2 to 4. Rounds 2 and 4 failed with the same message (checks/board_tb.sv:32: Replay did not advance at the divided tick); round 3 failed with a syntax error at scu35/top.sv:67 in between, so no consecutive repeat was recorded. Every worker attempt saved an edit, so no `no change saved` event occurred. No `same failure repeated` event, owner-to-fallback switch or alternate-model attempt was logged, and the SCU35 workflow configures no alternate model. The board check there routes by output only on the implementation step, which never ran. The integration worker's round 3 edit damaged an instance port list and its round 4 edit repaired the syntax but not the divided-tick behavior. Implementation and Vivado never ran, no judge score exists, and the retry fixes did not change this outcome.

A sixth trial on KCU116 ([run c7cf482d](../runs/workflow-runs/c7cf482d-eba4-4fd3-a0c3-a1345dbdf222/run.json), `qwen3:8b`, the exact command above, fixture byte-identical to the frozen copy before and after) failed after 902 seconds and 16 model calls across eight worker attempts and published no candidate. The run stopped on `Factory wall-time budget exhausted` while the round 4 board attempt was starting, not on the attempt ladder. The simulation gate failed in rounds 1 to 3: round 1 on a missing `rst_n` port connection in checks/press_tb.sv:7, then twice on `Fixture HDL must be standalone and use the fixture's public interface`. The RTL worker used its 180-second limit in rounds 1, 2 and 4, and the board worker in round 3 (150 s, ended on time). The runner logged `no change saved` for the RTL worker in round 2 and the board worker in round 3. The repeated standalone-interface diagnostic had no source location. No `same failure repeated` event, owner-to-fallback switch or alternate-model attempt was logged, and the workflow configures no alternate model. The no-progress notes did not change the worker behavior. Implementation never ran, so Vivado was not a factor, and no judge score exists. This was the only trial of this round, so six trials on this fixture have failed at the simulation gate and none has a passing unattended run.

### 39.15 Factory recovery implementation status (December 9)

The shared runner now writes separate `no change saved to its output files` and `same failure repeated` log lines. The corresponding retry prompts name only the condition that occurred. Factory attempts record each agent invocation's model-call count, and the run state stores the aggregate. A factory worker with an `hdl_source` output gets compile-after-edit enabled by default; an explicit false setting still disables it. If an attempt changed none of its declared outputs, the runner can recover one complete HDL module from the reply only when its module name matches one owned output file. It logs `recovered code from the reply`; the configured checks remain the acceptance gate. It does not recover code after any output changed.

The core test no longer imports the Evals project-task runner; its separate-judge test now lives under `examples/eval/test`, so the core builds and tests without `examples/eval`.

The shared runner also supports four opt-in additions. A project command can name a VCD file, and a failed assertion check then adds a bounded signal trace around the first failure to the diagnostic. A model server entry can set `timeScale`, which scales agent, command and factory wall budgets, and `think: false`, which disables Ollama-style reasoning. A factory agent step can set `cheapFirst: true` to make one plain attempt before the supervised ladder. A project can declare required `facts` as a source file and a regular expression; resolved values and sources are stored in the run, and unresolved facts become a checkpoint question or stop the run before any worker starts.

The full Windows suite passed 1,744 tests with 9 skipped, and the root and web TypeScript checks passed. The one failing test flags a stale script path in an uncommitted local note, not in tracked docs. None of these additions has been measured in a live run yet.

A SCU35 development run with the 12B model ([run 40a336ad](../runs/workflow-runs/40a336ad-c714-410b-ad3c-701e5f5de579/run.json), `gemma4-12b-ctx32768:latest`, the benchmark command above) ran the shared runner with the December 9 recovery changes and published no candidate. It ended in the failed state after 603 seconds, stopping on the capture check's four-round budget rather than a wall-time budget. The RTL worker used its full 150-second `maxSeconds` in all four rounds. Each trace shows one model request and no tool calls: the request was aborted at the limit before any reply, so nothing was saved, the capture simulation failed identically every round (`checks/capture_tb.sv:77: Capture stalled after 0 words`), and board integration, the second capture check, board simulation and Vivado never ran. The log showed `no change saved to its output files` in all four rounds and `same failure repeated` in rounds 3 and 4. No compile-after-edit fix, `recovered code from the reply` event, owner-to-fallback switch or alternate-model attempt occurred, since there was no edit or reply to act on and the workflow configures no alternate model. The new behaviors therefore had no effect. The run record stored `modelCalls` as 0 for every attempt and in total, while the traces show one request per attempt (four in all), so the new per-attempt count under-reports attempts that end at the time limit. No judge score exists because nothing was published.

A seventh trial on KCU116 ([run 8f9f6626](../runs/workflow-runs/8f9f6626-9525-4bb2-90f5-a5a2a9df1cf9/run.json), `gemma4-12b-ctx32768:latest`, the command above, fixture byte-identical to the frozen copy before and after) ended in the failed state after 900 seconds and published no candidate. The stop cause was `Factory wall-time budget exhausted` during the round 3 board attempt. The RTL worker (180 s) and board worker (150 s) reached their `maxSeconds` limits in every attempt, five in all, with the sixth cut off by the wall budget. The traces show one to three model requests and at most two tool calls per attempt (11 requests in all, including one empty reply and one file read), and no file was written. The simulation gate failed in rounds 1 and 2 (round 2: `checks/press_tb.sv:15: expected count 1, got 0`) and Vivado implementation never ran. The log showed `no change saved` for the RTL worker in rounds 1 to 3 and the board worker in rounds 1 and 2, and `same failure repeated` once, for the simulation check in round 2. No compile-after-edit fix, `recovered code from the reply` event, owner-to-fallback switch or alternate-model attempt occurred, because no worker saved an edit or produced a module, and the workflow configures no alternate model. The notes did not change behavior. The run record again stored `modelCalls` as 0 (the field is not populated for attempts that end at the time limit, or the aggregate is not updated), against the 11 requests in the traces. No judge score exists. Both 12B runs were limited by per-step time: the 12B model did not return a reply within 150 to 180 seconds in almost every attempt, so none of the new behaviors was exercised.

Both runs recorded zero model calls for attempts that ended at the agent time limit, because the count was taken when a reply finished. The count is now taken when each request is sent, so later runs include requests that were stopped by a budget.

### 39.16 KCU116 staged retries and Starter Pack

These changes added task wording, worker prompts and budgets learned from earlier KCU116 failures, so they live in a development copy, [`examples/factory/kcu116-press-counter-dev`](../examples/factory/kcu116-press-counter-dev/TASK.md), which the starter ships. The original `examples/factory/kcu116-press-counter` stays frozen as the held-out project; results in 39.16 to 39.20 come from the tuned version and are not held-out evidence.

The KCU116 project now checks the core before the board worker starts, repeats simulation on the integrated revision, and allows 420 seconds for Vivado after the earlier 295-second control. A routed failure sends the diagnostic and retry instructions to the selected worker. Reply recovery uses the declared write permission and the regular protected file writer. The public simulation reports the input, qualification threshold and sampled edge, and can attach a short VCD trace. Changes in waveform context no longer hide repetitions of the same error. The standalone HDL guard ignores comments while continuing to reject restricted source tokens.

| Live unattended run | Time | Requests from traces | Result |
| --- | ---: | ---: | --- |
| `9130500f`, staged Gemma 4 E4B | 220 s | 14 | Four failed core checks at the qualifying edge. |
| `91348b90`, trace and local Qwen3 8B fallback | 175 s | 14 | The comment scanner rejected two files. Qwen took over, and the remaining checks failed at elaboration and reset. |
| `442bdc5e`, comment fix and the same fallback | 114 s | 15 | The live model fixed its first elaboration error. The subsequent repairs still missed the qualifying edge. |

Each trial started with clean stub RTL and a disconnected board output. The independent judge stayed byte-identical, the workers received no edits or repair instructions during execution, and all three runs stopped before board integration. None published a snapshot for the judge. CLI request counts in these older run records are zero because the CLI adapter dropped the count returned by the agent. The adapter now carries the count through, and its regression test checks saved factory evidence.

The same public fixture is available under **Work → New project → KCU116 press counter (Factory)**. The pack copies the task, workflow, RTL stubs, KCU116 constraints and public checks. The separate judge stays in the evaluation tooling. The board-neutral **Factory project** starter remains available for other board projects.

### 39.17 Waveform evidence at the failing edge

The factory uses the Wave tab and agent tools' shared VCD parser and timescale conversion. When a check reports a failure time and names a VCD, the retry includes the signal values at that time, the closest available samples before and after it, and up to two preceding rising edges when the trace has one recognizable clock. The excerpt is capped at ten signals. The assertion remains the first diagnostic. A worker can use the read-only `wave_signals` and `wave_window` tools to inspect more of the waveform when the workflow grants those tools.

Replaying the saved KCU116 trace from run `442bdc5e` produced rows at 65, 75, 80 and 85 ns. At the failing 85 ns edge the excerpt showed the button held high, three consecutive samples, an expected count of one and an observed count of zero. The previous excerpt spent its entry budget on initialization at 0 ns and a transition at 5 ns. The built-in `wave_window` tool agreed with the new excerpt. A regression test covers a noisy startup and conversion from 85 ns to 8,500 ticks in a 10 ps VCD.

A fresh unattended run (`d11e4bf2`) stopped before simulation produced a waveform. A separate live replay of the saved faulty core (`0365a8d3`) confirmed that both Gemma 4 E4B and Qwen3 8B received the corrected failure row. Both repairs still failed the same 85 ns assertion. Neither run published a candidate.

### 39.18 Reuse of existing FPGA checks and debug tools

The KCU116 core worker can now call the existing read-only `trace_drivers` tool when the waveform identifies a wrong output and the cause in RTL is unclear. On the saved candidate from `442bdc5e`, depth 1 located `count <= count_reg` at line 90 and the updates to `count_reg` at lines 29 and 34. The worker can read those locations to confirm when each assignment executes. The trace parser matches signal names across files and can return multiple assignments or miss elaborated connections. Simulation remains the acceptance check. This replay showed the diagnostic value of the tool. A live repair using it has yet to pass.

- Keep the protected functional check early in the workflow. Earlier [cold-testbench trials](rounds/2026-11-29-quick-runs.md) found fewer escaped logic errors at the cost of more timeouts. Validate a new check against a known working design and a deliberate fault before using it to drive retries.
- Use the [cheap-first workflow](../examples/eval/workflows/cheap-first.json) for bounded RTL work with a good check. The comparison in §39.11 recorded seven passes out of eight for both cheap-first and the supervisor, with fewer model requests and less wall time for cheap-first. Keep the factory for work that needs coordinated stages, isolated edits, and recovery.
- For projects that supply a Vivado block-design Tcl export, reuse the [existing block-design checks](rounds/2026-12-03-fpga-milestones.md) for changed addresses, connections, clocks, and resets before full implementation. They caught an injected address overlap and a disconnected AXI reset in an actual design. For changes governed by timing or resource limits, use the existing Vivado report checks and require fresh evidence on the candidate revision.
- Keep compile-after-edit configurable. The [laptop comparison](rounds/2026-11-29-quick-runs.md) showed no pass-rate gain from running it after every edit. Use the stage's existing compile and simulation gate to decide whether to retry.

**Unattended retest.** The first launch (`6a7ba24e`) exposed a missing `trace_drivers` entry in the worker profile and stopped before contacting the model. The profile now grants the tool, and the regression loads that profile with the starter's tool overrides. The clean rerun (`b4346203`, local Gemma 4 E4B) took about 140 seconds and made 11 model requests across four rounds. Each attempt saved RTL, and every core check failed at 85 ns with an expected count of one and an observed count of zero. All three retry prompts included the waveform row at the failing edge. The worker's saved traces show file reads and writes only. Board integration and Vivado did not start, and the run published no candidate for independent scoring.

**Driver trace in the retry prompt.** Four isolated replays started from the same saved faulty RTL, with one repair opportunity each. Local Gemma 4 E4B received the failure waveform in all four. Two also received a depth-two assignment trace for `count`. Both waveform-only runs (`3ba0e7a1`, `b8846b2c`) still failed at 85 ns. One trace run (`54bc441a`) reached 1125 ns, where it returned zero when the check expected a saturated count of 15. The other (`ca4f7a39`) still failed at 85 ns. Neither variant passed the core check. Automatic trace insertion remains experimental.

**Skill drafting smoke test.** A separate Icarus fixture initially failed a one-edge output check and passed after removing an extra register stage. The existing skill feature rejected the failure-only event sequence. With the edit and passing result included, the live local Gemma model drafted a skill and the app's save function wrote it disabled in an isolated agent profile. The draft suggested changing thresholds even though the verified edit concerned register latency. This checked drafting and saving with actual simulator results. Testing whether a reviewed draft improves a later task remains separate.

### 39.19 Current unattended verification

- **Stream-counter reference.** A standalone run with local Gemma 4 E4B completed in 44.7 seconds with 22 model requests. Regression, acceptance and worker simulation passed, and the factory published revision `d031650ef92fc5a72e98f9b03e9def44944517a0d062e04e62c0d9d4836acc83`. Rehashing the snapshot reproduced the revision, and the separate judge passed. An earlier reference attempt overlapped the KCU116 run on the same Ollama server and exhausted its 300-second budget before publishing.
- **KCU116.** The clean starter run `f2c71f4c` with local Qwen3 8B stopped after four failed core checks. In the first three rounds the worker reached its 180-second limit without saving an edit, leaving the original 85 ns failure. The fourth round saved RTL and failed the reset check at 25 ns with an unknown count. Board integration and Vivado never ran, and there was no published candidate for the independent judge.
- **Regression suite.** The 133 scoped workflow, factory and waveform tests passed, along with backend and web typechecks.

### 39.20 Model fallback in the workflow editor

An agent step's **Model & lookup options → Retry & fallback options** can use another model on the same endpoint, or select a different configured server and an optional model. A selected server supplies its default model when the fallback model field is empty. The fallback applies when a failure route returns to the step after a timeout, no saved change, or a repeated check failure. The step's time limit applies to its initial attempt and the optional retry limit applies when the route returns to it.

The clean KCU116 run `b6a8fb61` switched from Qwen3 8B to Gemma 4 E4B on the same local endpoint after each timeout. Both fallback attempts saved a file, and the run stopped at the protected core check without publishing. The second repair replaced the module with a fragment using the full-file tool. The starter now grants the existing line-edit tool for narrow repairs. In replay `fd6bbd44`, Gemma used it to replace nine lines and leave the rest of the module in place. The edited candidate still failed compilation. The automated tests also exercised the backup server's configured default model and an explicit model on a different simulated endpoint.

The separate deterministic RTL control passed the protected core and board simulations and the independent judge across four core thresholds and 240 randomized input segments. Vivado implemented it at 300 MHz, routed all 47 routable nets, and wrote a bitstream. The final timing report shows +2.051 ns setup slack and +0.058 ns hold slack. This control used isolated RTL and the stock KCU116 pin constraints. The starter continues to begin from the incomplete design.

The runner now reads the mismatch lines a bench prints (`expected X, got Y`, with an optional time and signal name) and states in clock cycles whether the output is late or early by one to four cycles, stuck at one value, or x/z after reset. The hint reuses the error library: the late wording is unchanged and three new entries (sim-early-output, sim-stuck-output, sim-x-after-reset) carry the other verdicts. Library hints are on by default when a workflow has a factory block; `--no-error-hints` or an explicit false switch turns them off, and non-factory workflows are unchanged. The bench convention is documented in HOWTO.md and shown in the starter's placeholder bench, and the KCU116 development copy now reports up to eight mismatches before stopping. The detector is unit tested and was run on the development bench's output, but its effect on model success rates has not been measured.

### 39.21 Error-library hints on and off (December 9)

Same model (Gemma 4 E4B), same workflows and fixtures; only factory error hints differed (`--no-error-hints`, or a copy of the workflow with `errorHints: false` outside the project, for the held-out repairs). Task set A used the held-out repair and pulse-stretcher tasks with two attempts each and a 75-second solver budget; B was the SCU35 capture command and C the KCU116 command, one run each. Run folders are `runs/hints-ab-20261209/A-on`, `A-off` and the `runs/hints-ab-20261209-{A,B,C}-{on,off}.log` files.

| Task | Hints on: passes, calls, time | Hints off: passes, calls, time |
|---|---|---|
| Counter wrap | 2/2, 14, 42.7 s | 2/2, 15, 47.7 s |
| Valid/ready deadlock | 1/2, 25, 99.5 s | 2/2, 17, 75.0 s |
| FIFO full flag | 1/2, 13, 90.7 s | 2/2, 13, 75.3 s |
| Pulse stretcher (new design) | 2/2, 10, 49.0 s | 2/2, 13, 40.4 s |
| SCU35 capture (`93e2ef04` on, `d403fee2` off) | 0/1, 20, 281 s | 0/1, 21, 212 s |
| KCU116 press counter (`4fa244f2` on, `bfb3426c` off) | 0/1, 46, 448 s | 0/1, 44, 347 s |

**Trace audit, 2026-12-09.** The C-on and C-off logs identify the runs above. The original table reversed their IDs and calls. Board durations now use saved workflow start to end, rounded to seconds. A uses solver seconds from the TSV. The A-on FIFO TSV counted eight calls across both trials and missed five requests in the aborted worker `20261209-194254-fpga`. Its two worker summaries in trial 1 show five calls each, and trial 2 used three. Preserve the original raw results. Across A, traces show 62 requests on and 58 off.

The repair and design totals were 6/8 with hints on and 8/8 with hints off, each verdict being the public check plus the separate judge. No hint of any kind, including the late, early, stuck and x-after-reset detectors, appeared in any of the 10 attempts or runs of the hints-on arm. The failing messages were assertion text without a run of expected/got rows, or compile errors, so there was no fired hint to follow, and the effect of a fired hint on the next attempt was not measured. The two hints-on failures were a valid/ready attempt that repeated the same stalled-payload assertion in all three rounds and a FIFO attempt that hit the 75-second limit after a syntax error. Neither SCU35 nor KCU116 published in either arm (the SCU35 hints-off run passed the capture checks and failed board simulation, the hints-on run failed the capture check in all four rounds), and the KCU116 fixture stayed byte-identical to the frozen copy before and after. With a 2-pass difference on 8 attempts and a known run-to-run noise of that size, this is no measurable effect of hints on this set, because the detectors never fired; a set whose benches print repeated expected/got rows is needed to test them.
