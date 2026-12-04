# AI for Hardware Development: Half-Year Review (content draft)

Draft built from the Knowledge Vault (`Study/Knowledge_Vault/RW`) and the Agent Bench repo (`docs/rounds`, `HANDOFF.md`, `docs/research/2026-11-29-assessment.md`).
Lines marked **[FILL]** have no source in the vault or repo; lines marked **[CHECK]** have a source but need your confirmation.
Server IP addresses are left out of the slides on purpose.

Suggested length: 11 slides. Time split 70 / 30 → slides 2–7 first half, slides 8–11 second half.

---

## Slide 1: Title

**AI-Assisted Hardware Development: Half-Year Review**
Local LLMs for Verilog, FPGA control and engineering knowledge
Siddhartha Kumar Singh · December 2026

---

# Part 1: First-half activities (70%)

## Slide 2: Background: why AI for hardware development

- **Goal:** speed up FPGA/RTL work (Verilog, Vivado/Vitis, Red Pitaya, RFSoC) with AI assistants that run inside the company.
- **GitHub Copilot restrictions:**
  - **[FILL]** the actual policy limits (code may not leave the network? only approved repos? Copilot CLI only?).
  - Office cloud options today: GitHub Copilot (CLI) and the Gemini API; no Claude or Codex.
  - Proprietary RTL and board designs → strong reason to keep inference **on-premise**.
- **Existing LLMs lack hardware knowledge:**
  - Weak on vendor- and version-specific facts (Vivado / PetaLinux release differences, RFDC clocking, register maps).
  - Generate RTL that compiles but has wrong logic, especially state machines and clocked logic.
  - Frequent "discipline" errors in open models: undefined modules, non-synthesizable code, simulation-only constructs.
- **Our direction:** local models + tools that check their work (compile, simulate, read the real hardware).

> Speaker note: Copilot is a general coding assistant. It does not know our boards, our tool versions, or our registers, and the code cannot freely leave the company. So we tested local models we fully control.

---

## Slide 3: OpenCode + Gemma 4: setup on the team GPU server

- **Stack:** OpenCode (terminal coding agent) → LM Studio → **Gemma 4 26B-A4B** (Unsloth quant, 100k context) on the shared NVIDIA **A40 (46 GB)** server. **[CHECK: A40 vs A100 — the Agent Bench plan calls the same server an A100]**
- **Problem found:** every request with tools failed in LM Studio's template engine. Plain chat worked, so the agent could not read or edit files or run commands.
- **Fix (built by me, no change to the shared LM Studio):** a small shared proxy on the server:
  1. Renders Google's official Gemma 4 chat template with full Jinja2
  2. Sends the raw prompt to LM Studio
  3. Converts Gemma's tool-call text back to OpenAI `tool_calls`
- **Result:** tool calling works for the whole team by changing one URL; latency about 1.1 s per short request (~70 tok/s), no extra GPU memory.
- **Constraint:** the GPU is shared. Only ~15 GB was free, so running a second model server was not possible.

> Speaker note: this is the first lesson: with local models, the plumbing (templates, tool-call formats) is half the work.

---

## Slide 4: Verilog coding with local models: tests and results

**What was tested**
- OpenCode on the earlier FPGA task harness: **0 of 16 tasks** passed, mostly from tool-call plumbing failures.
- VerilogEval (spec → RTL module, simulated against a reference), Gemma 4 small models, raw model vs. a harness with compile and simulation checks.
- 20 seeded SystemVerilog bugs (always-zero, one-cycle shift, stuck FSM, AXI-Stream TLAST, FIFO full flag, …), same model: raw vs. OpenCode vs. Agent Bench.

**Results**

| Test | Model | Raw model | With tools |
|---|---|---|---|
| VerilogEval held-out (117 problems) | Gemma 4 E4B | 49 (42%) | 64 (55%) with checks |
| VerilogEval dev (39 problems) | Gemma 4 12B | 21 | 28–29 with checks |
| RTL bug fixing (20 tasks) | Gemma 4 E4B | ~12 | OpenCode 13 |

**[CHECK]** VerilogEval and bug-fixing numbers are on the small Gemma 4 models (laptop); Gemma 4 26B on the server has not been scored yet.

> Speaker note: compile and simulation checks in the loop gave +13 problems on a test set we never tuned on. The gain came from cheap, deterministic checks, not from the model "thinking harder".

---

## Slide 5: Verilog coding: performance limitations

- **Wrong logic that compiles** is the main remaining failure: state machines and clocked logic. 10 of 117 problems timed out, nearly all hard FSMs.
- **Speed:** about 18 s per problem with checks vs. ~4 s raw; time is almost all model time (~6 replies × ~10 s).
- **One request at a time** on the local server → ideas like "generate several drafts and vote" cost too much time.
- **Benchmark ≠ our daily work:** VerilogEval is small puzzles. The one industry-style task set scored **0 of 30** with the small model.
- **Context and memory limits** on a shared GPU: we cannot load larger models next to existing jobs.
- **OpenCode with local models:** heavy prompts and many tools; small models break tool formats.

---

## Slide 6: FPGA orchestrator: Red Pitaya agent ("Ask My FPGA")

**What I developed**
- A local-LLM agent that **inspects, configures and predicts** the DSP chain in our custom Red Pitaya Z20 FPGA (lock-in detection + PID servo).
- Works from OpenCode / Continue (VS Code) through an **MCP server** to the board's C# API (SharpRPL).

**How it works**

```
Engineer question ─▶ LLM agent ─▶ MCP tools ─▶ C# API ─▶ Red Pitaya registers
                                     │
                     register catalog (names, Q-formats)
                     topology / block model (from the RTL)
```

- **Read / write:** "What is PI0's Kp?", "Set the LPF cutoff to …", with a plan-then-commit step for writes.
- **Predict (new):** reads live coefficients and builds each block's transfer function: cutoff, centre frequency / Q, poles, **stability**.
- **Honesty rule:** every answer is tagged *fact* (all values read live), *config*, or *unknown*. The agent never fills in a missing value with a guess.

---

## Slide 7: Red Pitaya agent: what worked and what didn't

**Succeeded**
- Read, write and MCP tools proven against a live board.
- Block-model engine for 12 DSP blocks (one-pole LPF, band-pass biquad, state-variable filter, PI, gain, NCO/mixer); self-test **29/29**, existing tool tests **10/10**.
- Found and fixed a **selector-order mismatch** between the topology file and the RTL.

**Problems encountered**
- Gemma 4 tool calling broken in LM Studio (fixed with the proxy, slide 3).
- Ambiguous coefficient formats (`float2fixed_e4` vs Q15.16) and one unclear signal source (ASG1 vs ASG2): the documentation and the RTL disagree.
- Filter sign convention needed confirming on hardware.
- **Whole-loop analysis** (open/closed-loop stability, phase margin) is designed but not built: per-block models are not enough for servo design.
- Ground-truth test on hardware (change a setting in the GUI, compare the agent's answer) still pending.

---

## Slide 8: First-half summary

**Achievements**
- Working on-premise AI coding setup for the team (OpenCode + Gemma 4) with tool calling fixed.
- Red Pitaya FPGA agent that reads, configures and models the DSP chain.
- Measured evidence that checks in the loop improve local models (42% → 55% on unseen VerilogEval problems).

**Identified problems**
- Small/medium local models: wrong logic in FSMs, weak at real project tasks (0/30 industry-style).
- Fragile tool calling; general agents (OpenCode) are heavy for small models.
- Shared GPU memory limits which models we can run.
- Models lack version-specific vendor knowledge.

**Why more capable LLMs are needed**
- Remaining errors are reasoning errors, which tools only detect and cannot fix.
- Real tasks (Vivado projects, RFSoC design updates, servo loop design) need longer context and multi-step reasoning.
- Planned targets: gpt-oss-120b, Qwen 27B-class, Gemma 4 26B, which need far more memory than is free on today's server.

---

# Part 2: Second-half activities (30%)

## Slide 9: Learning Harness (Agent Bench)

**[CHECK]** I assumed "Learning Harness" = Agent Bench. Change the name if it is a different project.

**Purpose:** one light, local-first workbench where local models do real FPGA work, and where every change to the harness is **measured** before it is kept.

**Architecture and features**
- Editor, terminal and waveform view + agent chat; edits and commands wait for approval.
- Agents (FPGA, testbench, verifier, …) and **workflows** (compile → lint → simulate → retry) with checkpoints.
- FPGA tools: Vivado log digest, IP lookup, register-map generator, calculators.
- **Error library:** known errors → causes → fixes, injected as short hints when a check fails.
- Evals screen: VerilogEval, RTLLM, CVDP, project tasks; model and hardware benchmarks.
- Optional: escalate to a bigger model after failed checks; private cloud helper (Copilot / Gemini) with redaction.

**How RAG improves hardware knowledge**
- Answers come from **the right version** of the vendor document and from **our project files**, not from the model's training memory.
- Every chunk carries document, release and section (e.g. UG1144 2025.2); keyword search for exact register / error names, vector search for plain questions, filtered by tool version.
- AMD documentation search (Ross) and the error library are connected; the answer cites its source.
- Lets a smaller local model handle questions it could not answer alone.
- **[CHECK]** The fair test of whether doc search helps (OpenCode and Agent Bench, each with/without) is planned, not yet measured.

---

## Slide 10: Mac Studio evaluation

**Why evaluate the Mac Studio**
- Large unified memory → models of 100B+ parameters (gpt-oss-120b) fit on one machine; today's shared GPU had only ~15 GB free.
- A dedicated machine for AI, so it does not compete with other GPU jobs.
- Low power and noise, desk-side; runs the same LM Studio / OpenAI-compatible API, so all our tools work unchanged.
- **[FILL]** model / chip and memory size, price.

**Comparison with the existing GPU server**

| | Existing GPU server | Mac Studio |
|---|---|---|
| Accelerator / memory | NVIDIA A40, 46 GB (shared) **[CHECK]** | **[FILL]** unified memory |
| Models | Gemma 4 26B-A4B | gpt-oss-120b, Qwen 27B |
| First-token time | **[FILL]** | **[FILL]** |
| Generation speed (tok/s) | ~63–70 (short replies) | **[FILL]** |
| Prompt processing at 8k / 32k tokens | **[FILL]** | **[FILL]** |
| 2 and 4 users at once | **[FILL]** | **[FILL]** |
| VerilogEval pass rate | **[FILL]** | **[FILL]** |

Where the numbers come from (one machine, same prompts, both servers in one report):

- Speed rows: `node examples/eval/scripts/perf/llm_perf.mjs --server office --server mac-gptoss --server mac-qwen` → `runs/perf/<time>/report.md` (first-token time, generation tok/s, prompt speed at 1k/8k/32k/64k tokens, 1/2/4 users at once). Replace the ~63–70 tok/s figure with this report's number so both machines are measured the same way.
- VerilogEval row: Evals → Model quality → "harness against raw", All tasks (156), once per server.
- Accelerator / memory row: `nvidia-smi` on the GPU server; the Mac's spec sheet.

**Why a purchase candidate** **[FILL after results]**
- Runs the larger models that slide 8 says we need.
- Cost per GB of model memory vs. a data-centre GPU **[FILL]**.
- Two machines (GPU server + Mac) can each run one agent at full speed in parallel.
- Weak points to state honestly: slower prompt processing than NVIDIA GPUs on long contexts **[CHECK with your numbers]**; no CUDA.

---

## Slide 11: Future plans

**FPGA AI agent**
- Red Pitaya: build the whole-loop servo model (open/closed loop, margins, step response) and the hardware ground-truth test.
- RTL debugging workflow: pass the 20-bug test set; then real RFSoC / Vivado tasks with a Vivado synthesis check in the loop.

**OpenCode with more capable models**
- Re-run all tests (VerilogEval, 20-bug set, project tasks) on gpt-oss-120b / Qwen-class models, OpenCode vs. Agent Bench, same model and tasks.
- Measure whether AMD doc search (RAG) helps.

**Future AI environment requirements**
- Memory for 100B+-class models with long context (≥ 64k tokens).
- Several requests at once (team use; drafts + voting).
- Fully on-premise; versioned vendor-document and project knowledge base.
- Optional escalation to an approved cloud model for hard cases.

**Next-year hardware investment** **[FILL]**
- Decision on Mac Studio vs. additional NVIDIA GPU capacity, based on the slide 10 results.
- Quantity, budget and timeline.

---

## Numbers and facts to confirm before presenting

1. Copilot restriction details (slide 2).
2. Server GPU: the vault notes say **A40 46 GB**; the Agent Bench plan says **A100** (slides 3, 10).
3. Mac Studio spec, price and all benchmark numbers (slide 10).
4. "Learning Harness" = Agent Bench? (slide 9).
5. Whether to show the Agent Bench bug-fixing score (4/20 on Dec 3, below raw and OpenCode; a fix is built but not yet measured). It is left out of slide 4; add it if you want to present the full picture.
6. Hardware investment numbers (slide 11).
