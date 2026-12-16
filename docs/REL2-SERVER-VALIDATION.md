# REL2 server validation

The current preview.4 candidate remains HOLD after its failed local project-question gate. Record server-only results separately; they do not erase that failed gate or establish release readiness.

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
| Streaming | Tool names/argument fragments reconstruct correctly; repeated delta names are not doubled |
| Multiple calls | Only supported calls run; every skipped call is explicitly reported |
| Reasoning | Supported reasoning configuration is accepted; reasoning stays out of the visible answer and file body |
| Structured response | Valid JSON is parsed; schema/argument errors remain errors rather than fabricated success |
| Malformed/truncated response | Bounded recovery or an explicit final error; no partial write and no infinite retry |
| Server error/cancellation | Error or interruption is visible; it cannot produce a verified engineering result |

Use the existing provider-specific `nativeTools` and reasoning settings only as supported by that server. GPT-OSS formatting must be handled by the provider's Harmony-compatible template. Do not change the working local model configuration to accommodate a server-specific issue.

On a source checkout of the exact candidate, run the offline protocol fixtures before real requests:

```sh
npm test -- test/model-protocols.test.ts test/model.test.ts test/native-calls.test.ts test/harmony.test.ts test/c3-parser-retry.test.ts test/model-completion.test.ts
```

Keep real server performance qualification distinct from offline protocol correctness. On each actual server/model, compare the candidate with the approved baseline app on that same server, model and frozen settings, using unchanged tasks, independent checks and budgets. Record all trials and infrastructure failures; do not replace failed trials or relax criteria. A cross-model or cross-hardware timing difference is not evidence of an app performance gain. The workstation's local C5a comparison does not qualify Qwen/GPT-OSS performance.

## Installed Work chat

With a fresh profile and a temporary copy of a supplied project, use the actual configured server model:

1. Ask a project question naming an RTL file. Require a file read, correct behavior and a source reference; the first unread guess must not anchor the later answer.
2. Repair a small RTL defect against the supplied immutable bench. Independently check the result and verify the supplied bench is unchanged.
3. Request a follow-up edit. Confirm prior correct behavior is preserved, the relevant checks rerun and no unrelated files change.
4. Send a second message just after the first answer, then reopen the session. Confirm every message receives a reply and checkpoint order is correct. Repeat with Stop: pending messages must not trigger more inference.
5. Record correctness, active time, repeated failures, server errors and false verification claims. A missed required check remains incomplete.

## Vivado inspection and background builds

Use the host's existing Vivado installation and configuration mechanism. Use the previously qualified KCU116 project, approved part/top and matching constraints. Do not program hardware.

1. Open an existing `.xpr` with project context enabled. Automatic inspection must generate the read-only Tcl internally, show compile-order/IP information when present, list unknowns honestly and preserve all project files byte-for-byte. Reopen without edits: reuse cached inspection. Change a relevant input: refresh it.
2. Open an RTL-only folder. Confirm top inference, sources and constraints; ambiguity must remain explicit rather than guessed. No Vivado inspection should launch for ordinary RTL-only/software folders.
3. Start `vivado_build` with `background: true`, `stage: bitstream`, approved top/part/sources/XDC. Submission is pending. Observe stage updates while chat is idle without extra model requests.
4. Cancel an owned attempt. Confirm its process tree stops, the job is cancelled and verification is incomplete. Start a new attempt and confirm old attempts cannot overwrite its reports.
5. Restart the app during a build and after completion. Recover status and progress from persisted records. Lost work is interrupted/incomplete; a stored success note must never override a failed or stale current job. A recovered PID alone must not authorize killing another process.
6. For the completed current attempt, inspect raw setup/hold timing, route status, DRC, constraint coverage, utilization and a fresh nonempty bitstream. Match job ID, attempt, input hashes, top/device and artifact hashes. Record SHA-256 and report values. Explicitly document any untimed external I/O.
7. Change the copied XDC/source: verification becomes stale. Corrupt a copied report/bitstream: verification cannot pass. Do this only in the validation copy, retaining the original evidence.

For a host without Vivado/device support, mark the affected checks **UNAVAILABLE** and leave release qualification open. Do not substitute fixture results for the installed-app build.

## Release decision

Record PASS, FAIL or UNAVAILABLE for every row, package hashes, model/Vivado versions, evidence paths and rollback. Require baseline correctness/questions, lower wasted time, zero observed false verification claims, a clean relevant regression decision and installed-app engineering acceptance. Any failed or unavailable required gate means **HOLD**. Only all required gates passing supports **READY FOR RELEASE** and a user release decision. Publication/deployment/merge still requires the user's approval.
