# Evals page, 2026-11-29

The owner asked to put VerilogEval, RTLLM, CVDP and repository evaluations under Evals. The optional evaluation plugin now supplies one screen with those four suites and the existing Results browser. Lab tools controls its sidebar visibility. Remembered Results navigation migrates to Evals.

VerilogEval retains workflow selection, splits, per-problem output and saved runs. RTLLM and project tasks run their existing CLIs as managed child processes. CVDP runs its Bash adapter against a task-limited dataset copy. CVDP does not expose unsupported repeat or per-task seconds controls. All generic jobs default to one task; VerilogEval retains its explicit split/problem picker.

The suite catalog checks benchmark/source paths and tool availability. Project task discovery reads manifests and checks declared source file availability, without loading private checks. RTLLM discovery is bounded to avoid recursively walking an unrelated large folder. Missing prerequisites block launch. Job requests use fixed argument arrays, configured model IDs, bounded counts, unique artifacts and bounded logs. Child runners receive the app's local configuration path through an environment variable.

Managed history uses atomic writes and validates stored records. Restarted active jobs become interrupted. Stop and server shutdown cancel process trees; failed cancellation keeps the process tracked so later cleanup can retry. The optional plugin returns a disposer, and server shutdown calls it once.

Verification evidence:

- Navigation migration, catalog discovery/prerequisites, server plugin disposal, bounded RTLLM discovery, and Unicode history regressions were observed failing before their corresponding implementation fixes, then passing.
- Subagent dashboard tests also cover request scoping, supported modes, prerequisite gates, bounded defaults/output, fixed launch arguments, stop/close races and shutdown. Initial route/UI tests were added after the first implementation; this does not claim a complete test-first cycle for those changes.
- Final evaluation/navigation/guide/plugin run: 129 tests passed across 28 files. Separate server/navigation checks: 40 passed. Root TypeScript and web typecheck/build passed. Vite retains its bundle-size warning.
- The core builds and runs its isolation checks in a temporary copy with `examples/eval` removed.
- The synthetic CVDP fixture uses a disposable three-row JSONL dataset and checks that a one-task run creates a one-row subset under an output path containing spaces. It passes with Git Bash outside the restricted test sandbox.
- Desktop app launched with the rebuilt web UI and Connected status. All four tabs, existing Results, setup blocking, run output, cancellation and history reload were checked through its local server UI.
- A full desktop restart retained both smoke records. Final screenshot verified padded forms and CVDP's supported controls with Run disabled for its missing prerequisites. Independent code review found the local configuration issue described above; it was fixed and covered by passing regressions.
- Actual RTLLM UI smoke job `4ea29509-1869-467e-a871-4c7ee220d152`: local model, raw, one task, one repeat, 30 seconds. The model returned zero tokens within the deadline; the runner recorded `TIME`, exit code 1 and failed job status. Artifacts and logs remain under `runs/eval-jobs/`. A second job was stopped through the UI and remained stopped after reload.

CVDP's full Docker/model evaluation was not run: the desktop prerequisite check reports unavailable Python/Docker. Project tasks require a source checkout. No full benchmark batch, downloads, dependency changes, commits or pushes were performed.
