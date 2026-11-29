# Fix group C: eval example, scripts, docs, code health

Read `briefs/fix-common.md` first. Your notes file letter is `c`.

Fix findings **#9, #17 to #22**:
- #9 Starting an eval run from the web UI gives HTTP 500 EISDIR (`examples/eval/plugin.ts` ~line 65): pass `path.join(options.dataDir, "config.local.json")` to `loadConfig`. Test it through the route.
- #17 VerilogEval setup/run scripts use the old report script path (`examples/eval/scripts/server_setup.sh`, `server_run.sh`). Resolve relative to the script; check the exit status before saying a comparison was saved.
- #18 CVDP harness build uses old paths (`examples/eval/scripts/bench/cvdp_agent/build.sh`, `Dockerfile`). Fix the Dockerfile path and COPY sources. Docker is not on this machine; check by reading and with `bash -n`.
- #19 `examples/eval/scripts/eval_local.sh` reads specs from the old `evals/` path. Use `$eval_root`; make a failed quality run show as failed, not skipped.
- #20 The RTLLM test depends on the checkout folder name (`examples/eval/test/bench-rtllm.test.ts`). Resolve `external/rtllm` from the repo root.
- #21 Docs name scripts that moved (`README.md`, `docs/server.md`, `docs/verilog-eval.md`, `examples/eval/evals-external/README.md`). Fix every path; grep for other `scripts/` references in docs that no longer exist and fix those too.
- #22 Remove unused imports: `src/session.ts:31`, `test/interface.test.ts:2`, `test/saved-runs.test.ts:1`, `examples/eval/test/eval-plugin.test.ts:1`, `examples/eval/test/eval-report.test.ts:18` (not `test/quality.test.ts`; another builder owns it).
