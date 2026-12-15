# REL2 qualification — HOLD

Source: `rel2` commit `6d8320d`, version `0.2.0-preview.3`. Qualification date: 2026-12-16. Implementation remains separate from `master`. Nothing was published, deployed, merged or programmed onto hardware.

The release is **HOLD**. Verification defects are repaired and real Vivado/tool validation passes, but performance acceptance and installed-server qualification remain incomplete. Raw evidence and private traces stay in the primary checkout's ignored `runs/rel2-qualification-20261216/` directory.

## Completed implementation

- Background submission and status-query success no longer establish engineering success. Queued/running remains pending; cancelled/interrupted incomplete; failed failed; changed inputs and superseded attempts stale.
- Completed evidence binds job, attempt, top, device, stage, launch time, source/constraint content and required artifact hashes. Vivado reads an immutable input snapshot, including quoted HDL includes. Partial manifests and replaced artifacts cannot inherit success. Foreground behavior is retained.
- Atomic persisted job writes prevent partial reads. Only the live owner may cancel a process, and termination must be confirmed. UI progress updates a session note without model calls, and pending engineering checks no longer display a green pass icon.
- Project facts refresh between turns and after edits. Workflow Vivado checks require shared signoff. The rename retry helper was isolated from factory imports after the integrated suite reproduced a direct-Node CLI regression.

## Measurements

These are the last matched development results, **before the new repairs**. There is no after-repair matched comparison, so no performance improvement is claimed.

| Metric | C5a baseline | Earlier integrated REL2 |
|---|---:|---:|
| Final independent code correctness | 12/12 | 10/12 |
| Project questions | 2/3 | 0/3 |
| Active time | 3,470 s | 4,931 s |
| Repeated-failure time | 1,254 s | 869 s |

The frozen four-arm prompt probe stopped as prescribed on `help-off-r1` HTTP 500. Before that, original-r1 reached 4,096 tokens in 267.945 s with 162 tool markers; facts-off-r1 returned a native tool call in 16 tokens/2.722 s. Only two responses completed. This does not isolate causation or justify removing facts/tools. No generated call was executed, no trial was replaced, and the shared lock was released.

## Regression evidence

- Full Windows run: **2,812 passed, 26 skipped, 2 failed** across 320 files. It ran during qualification before the final source freeze.
- The direct-Node CLI failure was reproduced and fixed; its suite subsequently passed 8/8. The bench-session timeout passed 3/3 in isolation; its cause is unconfirmed. The full suite was not rerun after these final corrections.
- Final focused Windows verification/job/signoff/rename checks: **41/41**. Relevant workflow/report/delivery checks also passed. Protocol fixtures: **57/57**, with no provider configuration changes.
- Frozen Linux candidate: **60/60** selected package/startup/job/manifest/CLI/rename tests; root and web typechecks passed. Both Windows typechecks also passed.
- Full-run skips: project-references 4, dev-checks 1, bench-rtllm 1, eval-run 4, cocotb-chat-session 1, cocotb-backend 10, timing-references 5. A starter C++ syntax subcheck also reported unavailable Windows `g++`. Skipped checks are not passes.
- No false engineering pass was observed in the new job-state, stale-input, artifact-replacement and partial-manifest controls. This is bounded test evidence, not a universal guarantee.

Current [Qwen function-calling documentation](https://qwen.readthedocs.io/en/stable/framework/function_call.html) and [OpenAI Harmony documentation](https://github.com/openai/harmony/blob/main/docs/format.md) were reviewed against the existing offline fixtures. Real Qwen/GPT-OSS qualification remains server-side; GPT-OSS was not installed.

## Real Vivado results

Vivado **2025.2**, using the supplied installation through the existing process-local configuration mechanism. Known-good scripted KCU116 LED design; `xcku5p-ffvb676-2-e`, top `kcu116_led_pattern`.

Attempt 2 was cancelled during read and owned-process termination was confirmed. Attempt 3 completed synthesis, implementation, reports, timing gate and bitstream in 256.8 seconds:

| Evidence | Result |
|---|---|
| Setup WNS / hold WHS | +1.895 ns / +0.066 ns |
| Routing | 56/56 routable nets routed; 0 routing errors |
| DRC | 0 checks found |
| Utilization | 11 LUT, 32 FF, 0 BRAM, 0 DSP |
| Internal constraint coverage | 0 no-clock registers; 0 unconstrained internal endpoints |
| Fresh bitstream | 15,431,269 bytes |

Bitstream SHA-256: `972deb8ecd977d48eb33238638ed446993c6b3dfc062d79102ec2faef0bedd0f`.

RTL-only discovery inferred the correct top and three modules. Generated read-only XPR inspection completed without user Tcl; all five input project files remained byte-identical and no extra files appeared in the copied project. The captured XPR produced no IP-status rows, so no IP-status claim is made.

A new process recovered the completed job as passed. Changing its XDC yielded stale; truncating the bound DRC report yielded incomplete; restoring the original files restored the pass. Reset input and four LED outputs have no external I/O delay constraints; external interface timing and physical board behavior are not validated. This is a known-good scripted tool run, not clean-start model autonomy or installed Linux acceptance.

## Linux artifacts and rollback

Built from `6d8320d` in isolated WSL Ubuntu 22.04 using the unchanged `scripts/linux/build-desktop.sh`, Node 22.24.0 and cached Linux dependencies.

Artifacts are in `runs/rel2-qualification-20261216/packages/` in the primary checkout:

| File | Bytes | SHA-256 |
|---|---:|---|
| `Agent Bench-0.2.0-preview.3.AppImage` | 140,690,688 | `9ac42c364736a3eacd322fafaa5fc2a3df6c3b7a2ee53cedb4325a6be7828ba7` |
| `agent-bench_0.2.0-preview.3_amd64.deb` | 109,110,440 | `a92000a201068f1bdea38271c7b17501754dd69e5580031bc5d8a92cce6f5a4d` |

Package hygiene passed: no repository runs/evaluation fixtures/private config; shipped `config.json` matches the repository. The SDK's public API resource directories are dependencies, not repository traces. Both packages launched under Xvfb with fresh profiles and `--no-sandbox`; each served `/api/config` HTTP 200. This is a backend launch smoke check, not an interactive UI or installed-app engineering qualification. The `.deb` was extracted, not installed; installed sandbox permissions were not checked. Maintainer/homepage remain the existing generic defaults.

Earlier private preview.1/.2 qualification artifacts remain identifiable and are superseded by preview.3. REL1 packages at `runs/rel1-20261215/rc-linux/` are untouched. Nothing was rolled out, so there is no deployment to undo. If a later approved rollout needs rollback, relaunch the retained REL1 AppImage or reinstall the retained REL1 `.deb`, preserving user data. Retained REL1 hashes are `1ec4b7b4433fac3d6d937d3fb402b0c2cddeefbf6418c8cc3647eea580cd28ac` (AppImage) and `14e900114d7d033500ec1dc3874c49afb0eabc3e5215ecbb0445a777a2f4d764` (`.deb`).

## Remaining release gates

1. Diagnose the model server's HTTP 500, then follow the frozen experimental protocol before selecting a performance correction. Restore matched correctness/questions and demonstrate lower wasted time before adoption.
2. Resolve or reliably reproduce the full-suite bench-session timeout and finish a clean regression decision.
3. Qualify the installed Linux app with the real server model and required Vivado build/progress/cancellation/restart checks. Read-only `/models` checks to `office`, `mac-gptoss` and `mac-qwen` timed out from this machine; no external inference or deployment was attempted.
4. Complete real Qwen/GPT-OSS server qualification. Automated Vivado inspection on project-open and interactive progress UI acceptance remain unqualified.

Decision: **HOLD**. The fixes and packages are concrete reviewable results; they do not satisfy the missing release gates.
