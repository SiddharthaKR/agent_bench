# REL2 final qualification — Preview.5

## Current reliability candidate

Version **0.2.0-preview.5**, production/test/package source **`f0b8a9c`**, on `rel2`. The Preview.4 follow-up was implemented, not merely planned. No changes to factory features, agent roles, token budgets, validation requirements, deployment scripts or configuration. Nothing published, deployed, pushed, merged or programmed.

Red-first defects and results:

- **QA1 evaluator:** independent Icarus simulation checks every default-width counter phase, conditional maximum-counter capture, subsequent registered use, zero-duty capture and ignored transient inputs. Four RTL mutations are rejected. Seventeen semantic/evaluator controls pass. Separate `c-series-question-v2.0.0` scores the same retained final answers for both arms: candidate **3/3**, C5a **2/3**. The baseline's previously passing fixed-latency answer fails V2; its equivalent maximum-count answer now passes. **Original frozen V1 gate remains candidate 1/3 vs C5a 2/3 — FAIL.** Original judge, fixtures, responses and scores remain intact. See [audit and versioning](REL2-QUESTION-EVALUATOR-V2.md).
- **QA2 checkpoint ownership:** six controls fail on the original session implementation. Three rapid same-file requests now own edits at actual dispatch, including steering during approval and queuing during finalization. Every checkpoint restores the expected file, conversation prefix and earlier verification evidence, removing later evidence. Relevant regressions **75/75** and both typechecks pass.
- **QA3 Stop persistence:** three red controls reproduced queued messages in snapshots and initial inference after immediate Stop. Cancelled message identities are excluded from agent queues, model context and snapshots; each cancellation stays visible. Multiple pending messages, duplicate text, immediate/settled snapshots, same-session resume, both fresh-process restarts and turn-number reuse pass. Relevant combined checks **21/21**, general session checks **47/47**, extended immediate-restart controls **3/3**; both typechecks pass.
- **QA4 inspection recovery:** timeout, failed exit and launch exception no longer permanently cache failure. Five cache controls cover unchanged-input recovery, six concurrent callers, successful caching and an older failure resolving after a new revision. Relevant checks **33/33** and root typecheck pass.
- **QA5 performance:** offline diagnosis of all six retained write trials is complete. **The +37.18% write regression remains measured; no write-speed improvement is claimed.** Completed-response time accounts for 428.368 s of the 481.0 s increase; tool execution adds 6.1 s. Native-parser recovery is included in response time, not counted twice. There is no demonstrated safe additional runtime correction; project context, tools and independent validation are preserved. See [cost breakdown and limits](REL2-WRITE-COST-20261216.md). The retained overall code comparison is 12/12 first/final passes and 11.64% lower aggregate active time.

No further live inference was launched: the one completed integrated Preview.4 batch and unchanged C5a evidence were reused. Those trials measure the earlier candidate; they do not constitute a new Preview.5 timing result. Session/cache changes have deterministic regression evidence. Actual installed Vivado and actual Qwen/GPT-OSS acceptance remain server-side.

**Audit correction:** earlier statements that the rejected answers missed conditional capture were wrong and are withdrawn. The prior claim that complete later request bodies had been audited is also withdrawn: retained traces contain message counts and incremental `newMessages`, not complete bodies. Targeted unread-context tests pass, but that trace format alone cannot substantiate the full-body claim. Historical V1 outcomes below remain unchanged.

**Clean integrated Preview.5 result:** **2,834 passed, 47 skipped, zero failures**; 323 passed files, 3 skipped files, 326 total; **248.32 s**. Root and web typechecks pass on the exact `f0b8a9c` source. All four new test files pass within this run. Same Linux prerequisites/exclusions as the earlier clean run: Node 22.24.0, installed Vitis headers via process-local `CPATH`, 60-second test/hook defaults, generated/copied artifact directories excluded. No product test or frozen check was removed. The 47 unavailable/platform-specific skips are the same categories listed in the historical regression section; they remain skips, not passes.

All **18** preserved original judge/fixture/response files match their pre-review SHA-256 manifest. Private red/green logs, hash verification, rescore and cost analysis: primary checkout `runs/rel2-preview4-review-20261216/`.

### Preview.5 packages and local decision

Built with unchanged `scripts/linux/build-desktop.sh` from `f0b8a9c`. Primary checkout `runs/rel2-preview4-review-20261216/packages/`:

| File | Bytes | SHA-256 |
|---|---:|---|
| Agent Bench-0.2.0-preview.5.AppImage | 140,690,638 | `63cb41f394c0e57244399049c409c7596c1fb2cf596c7054815ea832b17d77f4` |
| agent-bench_0.2.0-preview.5_amd64.deb | 109,112,680 | `474755be55ddef1aacfa1f203c9ab903c83c5a8f9fee96fbd53a68d08e3d29b5` |

Copied packages independently rehashed on Windows. Archive hygiene: **15,955 entries, zero forbidden entries**, shipped configuration identical. Both extracted Debian and AppImage launched with fresh profiles under Xvfb and returned configuration HTTP **200**. These smoke checks use `--no-sandbox`; installed sandbox behavior remains unqualified. The first smoke setup failed before launch because its evidence path was mistyped; the corrected validation script passed, and the failed log is retained. No product change or rebuild was required for that script correction. Older packages and deployment/configuration are preserved.

**READY FOR SERVER VALIDATION: YES. READY FOR RELEASE: NO.** Local deterministic qualification and packaging are complete. This status uses the separately documented V2 adjudication and does not erase the failed original V1 gate. The measured write slowdown has not been fixed or remeasured; it remains an explicit performance acceptance limitation. Required installed-app Vivado/progress/cancel/restart and actual Qwen/GPT-OSS correctness/protocol/performance acceptance are **UNAVAILABLE on this workstation**, with no repeated connection attempts or local model installation. Follow [server validation instructions](REL2-SERVER-VALIDATION.md), retain every result and resolve required acceptance gaps before a release decision. No publication, deployment or merge is authorized by this status.

Real Vivado build/report/bitstream and progress-UI evidence below is reused where code is unchanged; the new cache-failure path is covered by red/green offline controls. The executor/signoff, model adapter, agents, configuration, desktop and Linux scripts match the prior live candidate. This does not claim installed-app acceptance, IP-status coverage, physical hardware operation or clean-start autonomous design.

## Preview.4 evaluator correction

**Correction:** the previous semantic diagnosis of the question failures was wrong. Simulation confirms conditional maximum-count capture and next-edge registered use. Separate evaluator v2.0.0 controls reproduce V1 false negatives and the baseline fixed-latency false positive. Identical offline rescoring gives **REL2 3/3 vs C5a 2/3** under V2. The frozen **V1 gate remains 1/3 vs 2/3 — FAIL**; original judge, fixtures, responses and scores are unchanged. See [the independent audit](REL2-QUESTION-EVALUATOR-V2.md).

Checkpoint ownership, Stop persistence, failed-inspection caching and write-time diagnosis are complete as recorded above; no new inference was launched.

## Original preview.4 qualification (V1, retained historical record)

Qualification date: 2026-12-16. Version: **0.2.0-preview.4**. Production/package source: `298c6c4`; final test and live-candidate revision: `b07c1ca`. The later commits change tests and documentation only; production, agents, web, configuration, desktop packaging and Linux scripts match the package source. Work remains on `rel2`, separate from `master`. Nothing was published, deployed, pushed, merged or programmed onto hardware.

**READY FOR SERVER VALIDATION: NO — the local project-question gate failed. READY FOR RELEASE: NO.** Regression, real-tool and package checks pass within the limits below. The single live comparison restored code correctness and lowered aggregate time, but questions scored 1/3 against the required C5a 2/3. Packages and server instructions are prepared; the candidate is not promoted. Actual installed-app and Qwen/GPT-OSS qualification also remains server-side.

## Demonstrated defects corrected

- Background submission/query success cannot establish engineering success. Queued/running is pending; cancelled/interrupted incomplete; failed failed; changed inputs or superseded attempts stale. Successful completion requires shared report signoff and matching job, attempt, top/device, immutable input hashes and artifact hashes. Foreground builds remain supported.
- Per-attempt directories, atomic job records, owned-process cancellation and fresh-process recovery prevent overlapping, partial or recovered work from inheriting success. Workflow checks share signoff. Project facts refresh after changes.
- Captured traces showed complete plaintext tool calls followed by repeated tool blocks and invented results. Local plaintext Ollama streams now stop after the first validated complete call. Native providers, invalid/incomplete calls, normal final answers, existing tools and the 4,096-token cap are preserved. Missing cancelled-stream usage is explicitly estimated; no measured token-rate claim is made from it.
- A rejected unread answer is removed from subsequent model context rather than anchoring the post-read answer. No extra reminder was added.
- Red-first tests reproduced messages lost or checkpointed out of order during finalization, Stop replaying queued messages, and saved success notes overriding failed restored jobs. These are corrected.
- Automatic existing-XPR inspection calls the existing generated read-only Tcl path with a bounded timeout and input-hash cache. Ordinary RTL/software folders retain offline discovery.
- Full-suite diagnosis corrected two test-harness defects: duplicate serialized typechecks in temporary-copy isolation, and POSIX expansion of inline JavaScript backticks in diagnostic fixtures. Unique checks, assertions and the explicit isolation deadline remain intact.

## Performance qualification

The frozen four-arm probe remains stopped at its prescribed HTTP 500. Only original-r1 (4,096 tokens, 267.945 s, 162 tool markers) and facts-off-r1 (native call, 16 tokens, 2.722 s) completed. No arm was replaced; this does not isolate a facts/tool-menu effect.

Offline replay of the saved original stream dispatched exactly the same call while reading **19 instead of 3,455 frames**, 47 instead of 7,931 text characters, and confirmed cancellation. C-series project-context construction took 2–17 ms cold, about 2 ms repeated, with 714–763 characters. That CPU cost is small; it does not rule out a model-behavior effect from prompt changes. The frozen probe did not isolate that effect, so facts and tool capabilities were retained. Offline replay alone is not a measured solve-rate or live-speed gain.

One integrated candidate batch completed: 5 unchanged cases × 3 repetitions; historical C5a baseline reused. The frozen comparator accepted exact fixture hash, model digest, server configuration, temperature 0.2, reasoning setting `none`, reply cap and budgets. The shared lock was released. No replacement trials or new ablation arms. Historical baseline reuse limits temporal control; three unseeded repeats per case do not establish statistical reliability.

| Metric | C5a `38dba9f` | Earlier REL2 `96a7848` | Final candidate |
|---|---:|---:|---:|
| Independent final code passes | 12/12 | 10/12 | **12/12** |
| Independent first-patch code passes | 12/12 | 11/12 | **12/12** |
| Project questions | 2/3 | 0/3 | **1/3 — FAIL** |
| Code active time | 3,469.9 s | 4,931.2 s | **3,066.0 s** |
| Post-third-failure time, replayed definition below | 1,255.5 s | 624.0 s | **1,128.7 s** |
| Repeated executed code-tool calls | 45 | 41 | **40** |
| Observed false Verified labels | 0 | 0 | **0** |

Code active time is **11.64% lower than C5a** and 37.82% lower than earlier REL2. Gains are concentrated in repair (982.0 → 130.2 s); write worsened (1,293.6 → 1,774.6 s), diagnose was nearly unchanged (359.0 → 356.5 s), and follow-up fell slightly (835.3 → 804.7 s). Total code-tool calls rose 138 → 143 and model-request rows 173 → 175; helper-model calls stayed zero. This is a bounded aggregate improvement, not uniformly faster behavior.

The replayed failure-time row sums elapsed time from the third failed `run_sim` completion in each turn to that turn's end. It includes later productive work and final generation, does not require identical fingerprints, and is a diagnostic proxy rather than pure wasted time. The same replay was applied to all three runs (`failure-time.mjs`, `failure-time-comparison.json` for C5a/final and `failure-time-historical.json` for earlier REL2). It fell 10.10% versus C5a but rose versus earlier REL2. Historical quoted estimates 1,254/869 s used different boundaries and are retained as historical, not substituted for this explicit replay. The release decision does not depend on resolving that discrepancy: the unchanged question gate fails.

The current trace audit observed **23 validated complete-tool cancellations and zero length-limited replies**. Usage is estimated for those 23 response rows; aggregate token totals in the frozen comparison mix reported and estimated values and do not support a precise token-rate or token-saving claim. There were zero outer timeouts; write-r1 and write-r3 used their 600 s internal session limits. No preservation or unrelated code regression was observed.

**Historical diagnosis withdrawn.** The original question gate failed V1, but the answers' semantics and the claimed complete-body audit were misdiagnosed. See the current simulation/V2 audit and trace limitations above. The original gate, raw `question-audit.json` and retained traces remain preserved; no fixture-specific hints, replacement trials or frozen-judge edits were made.

## Regression decision

- **Clean integrated Linux run at `b07c1ca`: 2,803 passed, 47 skipped, zero failures**, 319 passed files and 3 skipped files, 322 total; 334.85 s. Generated/copied artifact directories were excluded, not product tests. Root and web typechecks pass.
- Selected packaged-Linux tests: **78/78**, including new completion/finalization/context and provider protocol fixtures. Focused Windows fixes: **78/78**; portable diagnostic fixtures **8/8 on each platform**; corrected temporary-copy isolation **2/2 on Windows in 18.3 s** under the unchanged 120 s limit. Root checking completed at 8.4 s, web build at 11.2 s, nested assertions at 17.1 s.
- The first complete Linux run had 2,798 passed, 47 skipped, 5 failed. Two failures were the reproduced quoting fixtures, two were the HLS starter/nested suite missing installed SDK headers, and one exceeded the default 5 s quality-test timeout under load. The original g++ check passes with process-local `CPATH=/mnt/c/AMDDesignTools/2025.2/Vitis/include`. The final run uses the existing Windows qualification runner's 60 s test/hook defaults. No system or deployment configuration changed.
- The older Windows diagnostic run reproduced the isolation timeout. It was stopped after the clean Linux run, before live inference, to avoid duplicate test load. Its log is partial and is not a full clean Windows result. Three real Vitis HLS reference checks passed before stopping. The prior direct-Node CLI regression is fixed; its suite passes. The previously uncertain bench-session suite passes in the clean integrated Linux run.
- Linux skips: project references 16, dev checks 1, real Vivado fixture 1, bench RTLLM 1, testbench skeleton 4, cocotb chat 1, eval-run 4, Windows-specific Icarus path 1, cocotb backend 10, real HLS references 3, timing references 5. These are not passes. Separate Windows real-tool evidence is reused only where applicable.

## Vivado and progress evidence

Vivado **2025.2**, supplied installation, existing configuration mechanism. Known-good scripted KCU116 LED design, `xcku5p-ffvb676-2-e`, top `kcu116_led_pattern`. The executor/signoff code is unchanged by the final model/session fixes, so valid existing evidence is reused.

| Check | Measured result |
|---|---|
| Attempt 2 cancellation | Owned process termination confirmed |
| Attempt 3 build | Synthesis, implementation, timing gate and bitstream completed in 256.8 s |
| Setup WNS / hold WHS | +1.895 ns / +0.066 ns |
| Routing / DRC | 56/56 routable nets routed; 0 routing errors; 0 DRC checks found |
| Utilization | 11 LUT, 32 FF, 0 BRAM/DSP |
| Internal constraints | 0 no-clock registers; 0 unconstrained internal endpoints |
| Fresh bitstream | 15,431,269 bytes; SHA-256 `972deb8ecd977d48eb33238638ed446993c6b3dfc062d79102ec2faef0bedd0f` |

A new process recovered the completed job as passed. Changed XDC became stale; truncated DRC became incomplete; restoring original evidence restored the pass. RTL-only discovery found the correct top and three modules. Generated read-only inspection preserved five original project files byte-for-byte. Current automatic inspection of the existing XPR completed in **19,211.7 ms**, cached repeat **11.25 ms**, with four compile-order entries. No IP-status rows were produced, so no IP-status claim is made.

Browser rendering with copied job evidence showed one row updating from pending synthesis to pending route to failed route while chat was idle, with only one mock-model response. This verifies presentation without spending inference. Real tool cancellation/recovery is separate evidence; the combined installed-Linux-app flow remains a server check.

Reset input and four LED outputs lack external I/O delay constraints. External interface timing, physical board operation and clean-start model autonomy are not validated. No hardware was programmed.

## Linux packages and rollback

Built from `298c6c4` using unchanged `scripts/linux/build-desktop.sh`, isolated WSL Ubuntu 22.04, Node 22.24.0. Primary checkout: `runs/rel2-final-20261216/packages/`.

| File | Bytes | SHA-256 |
|---|---:|---|
| Agent Bench-0.2.0-preview.4.AppImage | 140,690,642 | `c62394c8445c08ad52e4e171d462bd5fcaa96f4f3be4c3ec7fa043f84bae069a` |
| agent-bench_0.2.0-preview.4_amd64.deb | 109,112,100 | `c8aafce84a6b1015ed9027e393c6bc3b70057cd619bf80953b673e236bfe8c51` |

Hygiene: 15,955 archive entries, zero forbidden entries, shipped configuration identical. AppImage and extracted .deb each launched under Xvfb with a fresh profile and configuration HTTP 200. These used `--no-sandbox`; installed sandbox behavior is not qualified. Existing deployment scripts, server configuration, REL1 and older REL2 artifacts are preserved.

No rollout occurred. For a later approved rollout, back up user data/configuration and retain the current installer. Roll back by reinstalling the retained .deb or launching the previous AppImage with preserved data. REL1 artifacts remain in `runs/rel1-20261215/rc-linux/`; preview.3 remains in `runs/rel2-qualification-20261216/packages/`.

## Remaining server gates

Follow [REL2-SERVER-VALIDATION.md](REL2-SERVER-VALIDATION.md): installed sandbox/startup, real configured-model question/repair/follow-up, installed background bitstream/progress/cancel/restart, and actual Qwen/GPT-OSS protocol/reasoning/performance checks. Those servers were previously unreachable; no repeated connection attempts or local model installs were made. Mark unavailable checks explicitly and retain HOLD until required server gates pass. Server validation readiness never implies release readiness.

Raw private evidence remains local in `runs/rel2-final-20261216/` and reused `runs/rel2-qualification-20261216/`. The copied installers' hashes and the retained real bitstream hash were rechecked after the live run. **Historical Preview.4 V1 decision: HOLD. READY FOR SERVER VALIDATION: NO. READY FOR RELEASE: NO.** The original V1 gate remains failed; the current corrected adjudication and Preview.5 decision appear at the top of this report. No unchanged-candidate resampling or further workstation model installation is justified.
