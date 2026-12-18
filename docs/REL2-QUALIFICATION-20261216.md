# REL2 qualification — Preview.8 candidate and Preview.7

## Preview.8 candidate — QA10–QA12 reliability fixes (2026-12-18)

Production, test and package source **`eef24aa364e7e5daa555e256db86422858897ec4`** on local master, version **0.2.0-preview.8** (English) and **0.2.0-preview.8-ja.1** (Japanese). The candidate contains QA10 `f6036cc` (reasoning drafts never dispatch), QA11 `fe5f549` (incomplete or negative timing evidence cannot pass), QA12 `95d9f11` (the approved edit is the applied edit; concurrent edits are preserved), the version commit `8a0ff37` and the test-isolation fix `eef24aa`. Details are in the [evidence log](HARNESS-IMPROVEMENT-PLAN.md#evidence-log). Unrelated uncommitted work in the primary checkout is excluded.

| Check | Result | Evidence |
|---|---|---|
| QA10–QA12 regressions | PASS | Failing-first tests at the adapter, reader, planner, workflow and session levels; English and Japanese session requests for QA10 |
| Integrated Linux suite | PASS | 3,043 passed / 47 skipped / 0 failed, 342 + 3 skipped files, 252.30 s, fresh WSL clone of `eef24aa`. The first run at `8a0ff37` found 1 failure from a home-folder leak in a test; fixed in `eef24aa` |
| Root and web typechecks | PASS | Same run |
| Linux packages, both editions | PASS | Hashes in `runs/rel2-qa10-12-20261218/package-sha256.txt`, Windows rehashes match; 15,957 entries and zero forbidden in each; versions correct; shipped config identical |
| Fresh-profile launch | PASS | All four packages: HTTP 200. English lang en with seven views. Japanese lang ja with 作業/トレース/エージェント plus the settings menu (`--no-sandbox` smoke) |
| Japanese layout screenshots | NOT RUN | No interface text or layout changed; WSL has no CJK fonts |
| Installed sandbox, `.deb` install | UNAVAILABLE | Server gate |
| Live Qwen / GPT-OSS behavior | UNAVAILABLE | Not run. Needs a check that reasoning-only replies do not become loops now that drafts are not promoted |
| Vivado build to bitstream, timing check on real reports | UNAVAILABLE | Not run; a retained Vivado 2025 report fixture was used |

**Server-validation decision: READY FOR SERVER VALIDATION** of the `eef24aa` packages under [server checks](REL2-SERVER-VALIDATION.md). **Release decision: HOLD** until the unavailable checks above pass. Nothing has been published, pushed or deployed. Preview.7 packages remain the rollback.
## Preview.7 trace reporting correction and local master alignment

Production/test/package source **`1a9f0e51033122b48bd825f49cabd419d71c8491`**, version **0.2.0-preview.7**. Work began from clean `rel2` at `cb24c9f`; primary `master` was `19b4175ce60a8177cc8ae95a73bc6b5e4c5e4581`, 59 commits behind. Local master integration is explicitly authorized for this task; no push, publication, external deployment or branch deletion is authorized.

**REL2-QA8 red-first evidence.** Persisted summaries kept request A's task while attaching the final steered request B's verification. Deterministic three-request streaming reported 204 tok/s against the fixture's matching 101.7 tok/s interval; these are mock values, not measured model performance. Read-only B could acquire A's check through the reader's whole-trace fallback. An additional red control reproduced immediate Stop before the next dispatch replacing the earlier valid summary. Logs: primary checkout `runs/rel2-preview7-20261216/trace-{corrected-red,undispatched-red}.log` (initial diagnosis logs are retained too).

**Correction.** The existing execution owner, counter offsets and walkthrough boundary now produce one execution snapshot for the writer and reader: task, checkpoint, model/server, calls/tokens, duration and verification. The existing top-level call/token/question counters remain cumulative for compatibility; optional `summary.execution` contains the current logical execution. Rates reuse the adapter's reported per-response output-token/generation intervals, excluding time between calls and earlier requests. Missing timing, missing usage or estimated usage suppresses speed; estimated-usage flags and raw events remain intact. Explicit no-verification prevents reader fallback across requests. The reader supplies this snapshot to the existing Trace screen; no UI redesign or second ownership system was introduced. Legacy traces without execution metadata retain their historical loading behavior; absent historical ownership cannot be reconstructed retroactively. Undispatched cancelled work does not replace the last executed summary.

**Regression evidence.** Tests inspect actual `summary.json`, persisted trace rows and `readTrace`, rather than only walkthrough events. Controls cover normal, A→B, three distinct token counts, verified A/unchecked B, engineering A/read-only B, steering cancellation, immediate pre-dispatch Stop, restart/reload, missing timing/usage, estimated local cutoff and legacy traces. Focused related Windows set **169/169**; final trace/Stop/checkpoint subset **28/28**; root and web typechecks pass. `src/trace.ts` already replaces complete summaries and needed no change; `TraceScreen.tsx` consumes the corrected reader output unchanged. Source diff inspected before freezing. **One clean integrated Linux run: 2,867 passed / 47 skipped / zero failures**, 325 passed files plus 3 skipped files (328 total), **263.14 seconds**, exact source `1a9f0e51033122b48bd825f49cabd419d71c8491`. Root/web typechecks pass. Same established Ubuntu 22.04 / Node 22.24.0 procedure, process-local installed Vitis include path, one worker, 60-second limits and generated/copied-artifact exclusions. The unchanged 47 skips are documented in the retained Preview.6 section below; unavailable/platform-specific checks remain skips. Integrated logs include current session/trace, background evidence, signoff, input/artifact validation and general software regressions. Built from that source with unchanged `scripts/linux/build-desktop.sh`. Independent Windows rehashes match the Linux manifest. Archive hygiene: **15,955 entries / zero forbidden**, packaged version **0.2.0-preview.7**, shipped configuration byte-identical. Extracted Debian and AppImage each launched with a fresh profile under Xvfb and served `/api/config` HTTP **200**. These use the established `--no-sandbox` smoke procedure, not an installed sandbox or actual model-service acceptance. Rollback installers, profiles and server configuration remain preserved; no new model inference occurred.

| Preview.7 installer | Bytes | SHA-256 |
|---|---:|---|
| Agent Bench-0.2.0-preview.7.AppImage | 140,690,663 | `35ca2f1dff2845ed4717e2f2796b02e42556d3314b53787281a7e599c444f1c4` |
| agent-bench_0.2.0-preview.7_amd64.deb | 109,113,188 | `5dac84516dc47d6722eaeca57d3529c39b7ac09a43c3d95a2f225d0e009e9587` |

Exact directory: `C:/Users/siddh/Documents/Personal/Harness/runs/rel2-preview7-20261216/packages/`. Logs/manifests: `linux-{integrated,build,smoke}.log`, `package-sha256.txt`, `windows-sha256.json`, `package-hygiene.json`, `{deb,appimage}-preview7-launch.json`. Earlier Preview.6/5/4 and REL1 packages remain available.

**Master preservation/integration.** Verified backup: primary checkout `runs/rel2-preview7-20261216/master-backup/`, **100 files / 1,163,825 bytes**, SHA-256 checked against every copied source. Recovery reference `backup/master-before-rel2-preview7-20261216` points to original master. The five overlapping documents exactly match earlier committed REL2 content after line-ending normalization (`document-overlap-audit.json`); no independent overlapping edit is being blindly replaced. Nonoverlapping README, roadmap, factory, slide, assistant, architecture/adapter and private evaluation work is excluded from REL2 commits and preserved. **Local integration completed:** first fast-forward `19b4175ce60a8177cc8ae95a73bc6b5e4c5e4581` → `5830d03be74a05d00026d9e5912955527832957e`, performed from the primary checkout that owns master. No merge commit, stash, forced checkout/reset, branch deletion or push. Master/REL2 divergence 0/0; qualified production source, version and configuration match `1a9f0e5`. All 95 nonoverlapping files were independently hash-verified unchanged after integration. Subsequent current-status notes in README, FPGA roadmap and the untracked Claude handoff retain their entire original content (verified by reversing only the inserted note); they and all unrelated edits remain unstaged. AGENTS/CLAUDE/GEMINI instructions continue to use the authoritative queue. Original files remain available in the verified backup, including the five intelligently advanced historical document versions.

**Post-integration checks on primary master:** 65/65 source smoke tests pass, root/web typechecks pass. The initial sandboxed smoke diagnostic passed 73 checks but encountered two symlink-fixture permission errors (one from an unintended generated `.build` copy). The unchanged intended six-file set passed with the established generated-artifact exclusions and normal host permissions; no test, deadline, product tool permission or assertion was weakened. Both logs are retained. Committed REL2 diff passes `git diff --check`; the preserved local factory plan still has its original Markdown hard-break whitespace at line 6, and the working-tree check reports it. It is unrelated and was not silently edited.

This record is followed by a documentation-only synchronization to master; no production/package changes or rebuild are needed. Final exact branch heads/divergence and preservation checks are in primary `runs/rel2-preview7-20261216/master-integration-final.json`. Private evidence also includes `master-fast-forward.log`, `master-integration.json`, `master-document-status-alignment.json`, `master-smoke{,-qualified}.log`, `master-{typecheck,web-typecheck}.log`.

**Remaining limits.** Retained earlier code **12/12**, V2 questions **3/3 vs 2/3**, frozen V1 **1/3 vs 2/3 FAIL** remain historical. The +37.18% write regression is unchanged; no new performance/model benchmark or synthesis/implementation was run. Actual installed Vivado, Qwen/GPT-OSS, installed sandbox and same-host performance acceptance remain server gates. Finish REL2 before R3/factory expansion.

**Preview.7 local decision:** TRACE FIX COMPLETE **YES**; READY FOR SERVER VALIDATION **YES**; READY FOR RELEASE **NO**. MASTER ALIGNED WITH REL2 **YES**; UNRELATED WORK PRESERVED **YES**. Local fast-forward and primary smoke/typechecks are complete; the final documentation-only synchronization preserves the qualified source and zero divergence. Next: actual installed server acceptance using the exact installers above. Required release blockers remain actual installed Vivado/Qwen/GPT-OSS/sandbox acceptance and an explicit performance acceptance decision for the retained +37.18% RTL write regression. No claim of new solve-rate, speed, hardware or clean-start autonomy.

## Preview.6 retained inspection and execution evidence integrity

Candidate **0.2.0-preview.6**, exact production/test/package source **`0470f1b019ab47150052849a9608caaa41f780ef`**, branch `rel2`. Work began from the clean existing REL2 worktree at `2764339`; the dirty primary `master` checkout and other worktrees were preserved. Nothing published, deployed, pushed, merged or programmed. Previous installers remain available for rollback.

### Reproduced defects and minimal corrections

- **REL2-QA6 inspection integrity:** injected exit 1/null results containing `AB_DONE` established `ran:true` and entered the success cache. Fatal `ERROR:` output after the marker also passed at exit 0. Eight assertions failed before production changes (including Tcl ordering and launch exceptions). The runner now requires exit 0, no timeout and completed output without fatal errors. Warnings and critical warnings alone remain valid. Launch exceptions become explicit unavailable inspection facts. The generated read-only Tcl places the completion marker after `close_project`, and no longer hides `report_compile_order` errors. Failed output exposes no computed facts; existing offline facts and unknowns remain. A separate red test reproduced removal of unknown compile-order/IP labels when a successful inspection emitted no matching rows; only answered unknowns are now removed. Existing cache eviction/deduplication code needed no further change. Retry without input changes, six concurrent callers, cached successes and an older failure settling after a newer revision all pass.
- **REL2-QA7 walkthrough isolation:** deterministic A-edit/simulation → steered B-edit, B-question and B-check/edit controls failed before the fix: only the final owner's card existed and it used the original run's evidence range. The existing dispatch/checkpoint ownership boundary now closes each preceding execution's walkthrough and starts a fresh event/metrics range. A check belongs to its producing execution, B without simulation stays not-run, a question owns no prior files, and an additional edit makes a preceding check stale. This uses contiguous executed-work boundaries, preserving explicitly queried job evidence rather than blindly filtering all events by turn. Three rapid same-file requests at approval, execution and finalization each restore expected files, history and earlier evidence; a mixed four-request approval → execution → finalization sequence also passes. Queued Stop and Stop after a steered edit retain earlier valid results without cancelled queued history or a fabricated successful check. Restored snapshots retain legacy compatibility; no schema migration was introduced.
- **REL2-QA7 asynchronous ownership:** a separate red control showed a restored job's note changing from origin turn 1 to unrelated active turn 3. Progress now uses its originating build step/job attempt, a captured callback owner or its persisted note owner. Unknown legacy ownership remains explicitly unowned (turn 0). The job ID, attempt and immutable input-hash evidence stay attached to the original step. Later `vivado_job` queries still contribute their independently validated current evidence to the querying work. No background jobs or linked evidence are discarded by an event-number filter.
- **Test-harness race:** the broader Windows set passed 242 tests and failed one pre-existing fake-Vivado cancellation assertion: the parent PID was recorded before the fake child wrote `fake.pid`, so cancellation could prevent the asserted file from ever existing. The fixture now waits for child initialization before cancellation, retaining both parent/child death checks. This is not a product fix or relaxed deadline. The corrected four-file set passed **34/34**; extended mixed ownership **10/10** and extended walkthrough/Stop **5/5** pass. Root/web typechecks pass. Development failures and corrections are retained rather than erased.

Private logs and local qualification scripts: primary checkout `runs/rel2-preview6-20261216/`. Red logs: `inspection-integrity-red.log`, `inspection-unknown-red.log`, `walkthrough-red.log`, `progress-ownership-red.log`; broad Windows diagnostic: `preview6-focused.log`; corrected controls: `preview6-corrected-focused.log`, `ownership-mixed-green.log`, `walkthrough-stop-green.log`. Final source diff was inspected with `git diff --check` before freezing. Installed server acceptance and physical hardware claims remain separate.

### Integrated qualification and packages

**Clean integrated Linux: 2,855 passed / 47 skipped / zero failures**, 324 passed files plus 3 skipped files, 327 total, **271.20 seconds**. Both root and web typechecks pass on exact source `0470f1b019ab47150052849a9608caaa41f780ef`. Established isolated WSL Ubuntu 22.04 checkout, Node 22.24.0, process-local installed Vitis include path, one worker, 60-second test/hook defaults and the same generated/copied-artifact exclusions as Preview.5. Exactly one integrated run was performed after the corrections were complete. No live inference, new synthesis/implementation, new models, tool reductions, permission changes or benchmark changes were requested or run. The existing optional Windows inspection fixture ran during focused tests; it is not installed Linux acceptance.

The unchanged 47 Linux skips are: project references 16, dev checks 1, real Vivado inspection 1, bench RTLLM 1, testbench skeleton 4, cocotb chat 1, eval-run 4, Windows-specific Icarus path 1, cocotb backend 10, real HLS references 3, timing references 5. These require unavailable fixtures, SDK/backends or the other platform and are not passes. Existing separate real-tool evidence is reused only within its stated scope. The integrated suite includes background verification, failed/cancelled/incomplete/stale builds, timing/routing/DRC/constraints, artifact/input-hash checks, RTL-only and XPR discovery, read-only questions, session/checkpoint/approval/steering, restart/Stop and general software editing/verification regressions. Submission, compilation and a generated bitstream cannot substitute for engineering correctness, behavioral simulation or timing signoff; missing or changed evidence cannot establish a pass.

Built using unchanged `scripts/linux/build-desktop.sh` on that exact source. Primary checkout installer directory: **`C:/Users/siddh/Documents/Personal/Harness/runs/rel2-preview6-20261216/packages/`**.

| File | Bytes | SHA-256 |
|---|---:|---|
| Agent Bench-0.2.0-preview.6.AppImage | 140,690,666 | `e9cf51fa24de9072af16e30155d39f6ae9efd1781c790363c1ddda4b1e634e32` |
| agent-bench_0.2.0-preview.6_amd64.deb | 109,113,184 | `095b9464f5c2ba1061569c1592744fe68c94f322bcb68f34ab98478d23edfb74` |

Independent Windows SHA-256 results match the Linux build manifest. Archive hygiene: **15,955 entries, zero forbidden entries**, packaged version **0.2.0-preview.6**, shipped config byte-identical. Both extracted Debian and AppImage fresh-profile launches under Xvfb served their app page and `/api/config` with HTTP **200**. No model inference was launched by this check; actual configured-model service health is still a server gate. Both smoke launches use `--no-sandbox`; installed sandbox behavior, actual `.deb` installation and an interactive installed engineering workflow remain unqualified. Logs: `linux-{integrated,build,smoke}.log`, `package-sha256.txt`, `windows-sha256.json`, `package-hygiene.json`, `{deb,appimage}-preview6-launch.json`. Preview.5 and earlier installers/profiles/deployment configuration are preserved. Roll back with the retained installer and preserved user data; no rollout occurred.

### Preserved evidence and remaining gates

The retained earlier code comparison remains **12/12**, corrected V2 questions **3/3 vs 2/3**, original frozen V1 **1/3 vs 2/3 FAIL**. These are historical candidate measurements, not new Preview.6 measurements. The **+37.18% RTL write regression remains unresolved**; response time dominates the retained diagnosis. No new reproducible shared performance defect was established, and no expensive benchmark or speculative provider change was launched. The [retained write-cost report](REL2-WRITE-COST-20261216.md) remains unchanged.

The [server instructions](REL2-SERVER-VALIDATION.md) now explicitly cover native/plaintext tools, normal streaming completion and cancellation, reasoning-token/context budgets, parsing recovery, repeated/fabricated output, actual versus rendered TTFT, generation speed, tool latency, total task cost and equivalent-budget correctness. Local Ollama generation cancellation is not presumed to work on every backend. Actual installed-app Vivado and actual Qwen/GPT-OSS protocol/correctness/performance acceptance remain **UNAVAILABLE** here. Reuse the existing real Vivado build/signoff evidence only within its stated limits. No new full real build or local inference was needed for these reliability fixes.

### Preview.6 release checkpoint

| Gate | Status | Scope / remaining limit |
|---|---|---|
| Vivado inspection integrity | PASS | Exit/timeout/fatal/cleanup, retry/cache/concurrency and unknown-fact controls |
| Checkpoint and walkthrough isolation | PASS | Approval/execution/finalization, per-request changes/checks, stale checks, restore/restart |
| Stop and restart reliability | PASS | Queued and steered cancellation; earlier valid results and snapshots preserved |
| FPGA verification correctness | PASS | Independent automated signoff/report/input/artifact regressions; real prior evidence reused within limits |
| General software development regressions | PASS | Integrated editing/checks, software tools, isolation, session and web fixtures |
| Performance limitations | FAIL | Retained RTL write +37.18%; no Preview.6 speed measurement or unsupported correction |
| Integrated automated tests | PASS | 2,855 pass / 47 skip / 0 fail; root/web typechecks pass |
| Linux package validation | PASS | Both installers, independent hashes, hygiene/version/config and fresh-profile HTTP-200 launch |
| Installed Vivado acceptance | UNAVAILABLE | Actual installed-app build/progress/cancel/restart and sandbox host checks pending |
| Actual Qwen/GPT-OSS acceptance | UNAVAILABLE | Real protocol/reasoning/correctness/equivalent-budget performance checks pending |

**READY FOR SERVER VALIDATION: YES**
**READY FOR RELEASE: NO**
**REMAINING RELEASE BLOCKERS:** actual installed-app Vivado acceptance, actual Qwen/GPT-OSS acceptance, installed sandbox behavior and a server acceptance decision addressing the retained write regression.
**EXACT INSTALLER LOCATION:** `C:/Users/siddh/Documents/Personal/Harness/runs/rel2-preview6-20261216/packages/` (filenames and hashes above).
**NEXT ACTION:** validate these exact verified installers on the intended servers using [REL2-SERVER-VALIDATION.md](REL2-SERVER-VALIDATION.md), retain every result and resolve the performance acceptance limitation. Continue REL2 before R3. No publication/deployment/merge/push authorization is implied.

## Preview.5 retained local qualification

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
