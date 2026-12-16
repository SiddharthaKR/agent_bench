# REL2 server validation

The current candidate is **Preview.7**, source `1a9f0e51033122b48bd825f49cabd419d71c8491`, containing the reproduced inspection-termination, walkthrough and asynchronous progress ownership corrections. Use the final package hashes and local readiness in the qualification report. Record server-only results separately; they do not establish release readiness by themselves. The original Preview.4 frozen V1 question gate remains **1/3 vs C5a 2/3 — FAIL**. The separately versioned, simulation-backed V2 correction gives **3/3 vs 2/3** on the same retained responses; it does not overwrite historical scores. See [evaluator audit](REL2-QUESTION-EVALUATOR-V2.md).

Use the candidate revision, installer names and SHA-256 values in `docs/REL2-QUALIFICATION-20261216.md`. A local status of **READY FOR SERVER VALIDATION** permits these checks to begin; it does not mean **READY FOR RELEASE**. Do not publish, change deployment scripts or merge as part of validation.

## Install and preserve rollback

1. Save the current installer and back up the app's user-data directory. Keep the existing deployed `config.local.json`, credentials and server configuration private.
2. Verify both installer hashes against the qualification report. Use the existing deployment/install procedure and a fresh validation profile. Do not replace the team's configuration with workstation settings.
3. Confirm the displayed app version, project folder and selected model. Inspect the installed `chrome-sandbox` ownership/mode under the host's existing security policy; local `--no-sandbox` smoke checks do not qualify installed sandbox behavior.
4. Confirm the app loads, `/api/config` responds and the shipped config matches the candidate. Retain the previous installer and profile backup. Roll back by reinstalling the previous `.deb` or launching its AppImage with the preserved data.

## Model protocol and compatibility

Run these checks on each actual Qwen and GPT-OSS server using its installed model and supported API settings. Do not install either model on the development workstation. Record server software/version, exact model ID and digest/revision, API mode, context/reply limits, temperature and reasoning configuration. Do not put API keys or full private prompts in the shared report.

| Check | Required observation |
|---|---|
| Model selection | Configured model ID resolves to the intended model; no placeholder or silent fallback |
| Native tools | A `read_file` call has valid arguments, runs once and receives its actual result |
| Plaintext tools | With the server's supported plaintext mode, one complete call dispatches once; malformed/incomplete calls remain bounded errors. Record unsupported modes explicitly |
| Streaming | Tool names/argument fragments reconstruct correctly; repeated delta names are not doubled |
| Completion/cancellation | Normal text completes; native and plaintext call streams complete or cancel safely. Confirm server generation actually stops, late deltas do not execute, and partial calls do not write files |
| Multiple calls | Only supported calls run; every skipped call is explicitly reported |
| Reasoning | Supported reasoning configuration is accepted; reasoning stays out of the visible answer and file body |
| Reasoning tokens | Record hidden/visible reasoning counts and whether they consume context/reply budget. Mark missing usage unknown; an estimate is not a measured generation rate |
| Structured response | Valid JSON is parsed; schema/argument errors remain errors rather than fabricated success |
| Malformed/truncated response | Bounded recovery or an explicit final error; no partial write and no infinite retry |
| Server error/cancellation | Error or interruption is visible; it cannot produce a verified engineering result |
| Repeated/fabricated results | A repeated tool block cannot trigger duplicate execution; model-written results cannot replace actual tool output or establish verification |
| Context consumption | Record initial/peak input usage, effective context window, compaction/truncation and remaining budget; retain required source and engineering context |
| Timing | Record request start, first actual streamed token, first rendered token/call, completion, tool start/end and task end. Separate TTFT, measured generated tokens/s, tool latency, retries and total completion time |

Use the existing provider-specific `nativeTools` and reasoning settings only as supported by that server. GPT-OSS formatting must be handled by the provider's Harmony-compatible template. Do not change the working local model configuration to accommodate a server-specific issue.

The local Ollama complete-call generation cutoff is qualified only for its documented local plaintext path. Do not assume OpenAI-compatible, Harmony, native-tool or remote streaming backends stop generation on client cancellation. Test the actual server behavior and report unsupported or untested cases. Native-call buffering can make rendered-call time differ from actual first-token latency; retain both when available. If the backend omits token usage or timing, label the metric UNAVAILABLE rather than inferring it from character counts. No provider changes are justified without a captured compatibility failure.

On a source checkout of the exact candidate, run the offline protocol fixtures before real requests:

```sh
npm test -- test/model-protocols.test.ts test/model.test.ts test/native-calls.test.ts test/harmony.test.ts test/c3-parser-retry.test.ts test/model-completion.test.ts
npm test -- test/session-trace-ownership.test.ts test/trace.test.ts test/traces.test.ts test/session-checkpoint-ownership.test.ts test/session-walkthrough-ownership.test.ts test/session-finalization.test.ts test/session-stop-persistence.test.ts test/project-context-recovery.test.ts test/project-facts-vivado.test.ts test/question-semantics-v2.test.ts
```

Keep real server performance qualification distinct from offline protocol correctness. On each actual server/model, compare the candidate with the approved baseline app on that same server, model and frozen settings, using unchanged tasks, independent checks and budgets. Record all trials and infrastructure failures; do not replace failed trials or relax criteria. A cross-model or cross-hardware timing difference is not evidence of an app performance gain. The workstation's local C5a comparison does not qualify Qwen/GPT-OSS performance.

Compare correctness at equivalent context/reply budgets, tool permissions, task deadlines and engineering checks. Account for reasoning tokens under the backend's actual limits; document any budget equivalence that cannot be established. Record repeated/fabricated calls and recovery costs alongside independent correctness. Actual Qwen/GPT-OSS protocol and performance acceptance remains UNAVAILABLE until run on those hosts; offline fixtures cannot substitute for it.

## Installed Work chat

With a fresh profile and a temporary copy of a supplied project, use the actual configured server model:

1. Ask a project question naming an RTL file. Require a file read, correct behavior and a source reference; the first unread guess must not anchor the later answer.
2. Repair a small RTL defect against the supplied immutable bench. Independently check the result and verify the supplied bench is unchanged.
3. Request a follow-up edit. Confirm prior correct behavior is preserved, the relevant checks rerun and no unrelated files change.
4. Send three rapid edits of the same temporary file, including while the first edit awaits approval and while its answer is finalizing. Restore each checkpoint separately; verify file contents, conversation prefixes and verification evidence ownership. Then queue multiple pending messages (include duplicate text), press Stop, save immediately, restart and resume. Cancelled requests must remain visibly cancelled and must never enter later model history or trigger inference. Reuse turn numbers after restoration and verify new requests still execute.
5. Record correctness, active time, repeated failures, server errors and false verification claims. A missed required check remains incomplete.
6. Let A edit RTL and pass simulation; steer B to edit without simulation, then ask an unrelated read-only question. B must not inherit A's check and the question must not own either edit. A successful check followed by another edit is stale. Retain each executed request's walkthrough and checkpoint. During background builds, subsequent questions and restart must retain the originating job/attempt/input revision and must not acquire ownership of progress notes.

7. Reload Trace after steering, Stop and restart: task text, model, checkpoint/verification and execution metrics must agree with the final walkthrough. A read-only or undispatched request must not acquire prior checks or speed. Missing timing/usage and estimated tokens must not produce measured speed. Keep cumulative session counters distinct from the execution snapshot.

## Vivado inspection and background builds

Use the host's existing Vivado installation and configuration mechanism. Use the previously qualified KCU116 project, approved part/top and matching constraints. Do not program hardware.

1. Open an existing `.xpr` with project context enabled. Automatic inspection must generate the read-only Tcl internally, show compile-order/IP information when present, list unknowns honestly and preserve all project files byte-for-byte. Reopen without edits: reuse cached inspection. Change a relevant input: refresh it. In a validation-only configuration, cause an inspection timeout or temporary launch failure, restore tool availability without changing project inputs, and confirm the next inspection recovers. Concurrent requests should share one attempt; a successful result remains cached.
   Inspection success requires exit 0, no timeout, completed operations including `close_project`, and no fatal error. `AB_DONE` followed by a nonzero/null exit or fatal error cannot establish success. Ordinary/critical warnings alone must not reject an otherwise valid project. Keep offline facts and unknowns after failure or missing rows. Run interruption controls only on the temporary inspection copy, preserving original XPR/RTL/XDC/IP and existing run directories.
2. Open an RTL-only folder. Confirm top inference, sources and constraints; ambiguity must remain explicit rather than guessed. No Vivado inspection should launch for ordinary RTL-only/software folders.
3. Start `vivado_build` with `background: true`, `stage: bitstream`, approved top/part/sources/XDC. Submission is pending. Observe stage updates while chat is idle without extra model requests.
4. Cancel an owned attempt. Confirm its process tree stops, the job is cancelled and verification is incomplete. Start a new attempt and confirm old attempts cannot overwrite its reports.
5. Restart the app during a build and after completion. Recover status and progress from persisted records. Lost work is interrupted/incomplete; a stored success note must never override a failed or stale current job. A recovered PID alone must not authorize killing another process.
6. For the completed current attempt, inspect raw setup/hold timing, route status, DRC, constraint coverage, utilization and a fresh nonempty bitstream. Match job ID, attempt, input hashes, top/device and artifact hashes. Record SHA-256 and report values. Explicitly document any untimed external I/O.
7. Change the copied XDC/source: verification becomes stale. Corrupt a copied report/bitstream: verification cannot pass. Do this only in the validation copy, retaining the original evidence.

For a host without Vivado/device support, mark the affected checks **UNAVAILABLE** and leave release qualification open. Do not substitute fixture results for the installed-app build.

## Release decision

Record PASS, FAIL or UNAVAILABLE for every row, package hashes, model/Vivado versions, evidence paths and rollback. Require baseline correctness/questions, lower wasted time, zero observed false verification claims, a clean relevant regression decision and installed-app engineering acceptance. Keep the original V1 gate visible alongside the documented V2 correction; apply the same versioned evaluator to both arms and independently review ambiguous wording. Do not tune model prompts to the evaluator. The retained write regression is still +37.18%; record same-host write and aggregate costs explicitly, including retries and generation, without claiming Preview.7 is faster from offline tests. Do not repeatedly reconnect to unavailable servers: mark them UNAVAILABLE and keep acceptance open.

Any failed or unavailable required acceptance gate means **HOLD**. **READY FOR SERVER VALIDATION** means the locally checked candidate can be evaluated on those hosts; **READY FOR RELEASE** requires completed server/installed-app acceptance and a decision addressing the visible performance limitation. Publication/deployment/merge still requires the user's approval.
