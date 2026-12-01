# Dynamic LM Studio models and real evaluation smoke checks

Agent Bench now discovers the live `/v1/models` catalog for configured LM Studio endpoints. The top bar keeps the endpoint and exact model as separate choices. **Settings → Scan LM Studio models** refreshes the list on demand; there is no periodic polling. A reachable endpoint with no loaded models shows **No model loaded**. An unreachable endpoint retains the configured model as an offline fallback. Chats start a separately attributed session when the model choice changes, workflow Agent steps may name different models, and one evaluation stays pinned to one exact model for its entire run.

The selected model override is carried through interactive sessions, workflow drafting and runs, VerilogEval, RTLLM, CVDP, project tasks, performance measurements, traces, and saved result rows. The production web build, both TypeScript checks, and 26 focused discovery/evaluation/UI tests passed before commit `6f9ca01`.

## Real-model smoke checks on 2026-12-02 (Japan time)

The `.126` and `.187` LM Studio endpoints timed out from the Windows laptop. Local Ollama was reachable and advertised four models, so the checks used configured server `local` with `gemma4-e4b-ctx32768:latest`.

| Benchmark | Scope | Result | Evidence |
|---|---|---|---|
| VerilogEval raw | One dev task, one attempt, 180-second limit | `Prob004_vector2`: **PASS**, 18.135 s | `runs/verilog-eval-raw/2026-12-01T23-16-23-110Z-19384/` |
| RTLLM raw | First active task, one attempt, 180-second limit | `accu`: **MISMATCH**, 17.65 s | `runs/real-smoke/rtllm/` and the appended `runs/results.tsv` row |
| CVDP raw | One non-commercial task requested | Not started: no usable Python installation; Docker Desktop engine was also stopped | The runner created its bounded one-row subset before Python failed; the scratch subset was removed after recording this result. |

The RTLLM mismatch is a valid end-to-end benchmark result: the model request, generated RTL, Icarus compile/simulation, and private judge all ran. These are smoke checks, not representative quality scores.

To complete CVDP, install a real Python 3 interpreter and dependencies from `external/cvdp/requirements.txt`, start Docker Desktop, confirm `docker version` shows a reachable server, and build `nvidia/cvdp-sim:v1.0.0`. Then rerun a one-task no-commercial raw job before attempting a larger batch.

## Cleanup

Removed only reproducible artifacts: desktop smoke/diagnostic logs, generated desktop and web bundles, distribution/build folders, simulator scratch output, Antigravity review output, and Python bytecode caches. Kept model configurations, dependencies, benchmark checkouts, historical cold-test logs, and all successful/graded run evidence.
