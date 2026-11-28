# Where Agent Bench stands, and what helps local models in FPGA work (2026-11-29)

Sources: this repo's measured runs (`HANDOFF.md`, `docs/rounds/2026-11-15-*`, `-11-17-experiments`, `-11-23-autoresearch`, `results.tsv`) and a web search on 2026-11-29 (links at the end). Paper numbers are as reported by the authors; none were re-checked here.

## 1. What the harness has proven

| Model | Set | Raw | Harness | Note |
|---|---|---|---|---|
| Gemma 4 E4B | VerilogEval held-out, 117 | 49 (42%) | 64 (55%) | never tuned on; compile errors 29 → 2 |
| Gemma 4 12B | VerilogEval dev, 39 | 21 | 28, 29 | median 18 s → 57–78 s |

- The gain is real and was measured honestly: frozen worktrees, a held-out set, a noise bar (5 of 39 flip between identical runs, so the keep bar is +3).
- **What produced the gain was cheap and deterministic:** a run can't end on uncompiled code, hints on known compile and simulation errors, the interface check against the spec header, skills loaded on demand, and a context of a few thousand tokens. This matches the 2026 synthesis-in-the-loop study: open-weight models fail early, on discipline errors such as undefined modules (40%), non-synthesizable constructs (29%) and simulation-only tasks (13%). Tools catch those well.
- **What did not help on this PC:** review gate, plan-first, thinking on, reply caps, harness-picked skills, multiple drafts with voting (V, W, Y), and a cold testbench without an explanation of the failure. Drafts lost because Ollama serves one request at a time, so every draft costs a full reply. The idea isn't wrong; it needs parallel slots.

## 2. Weak spots

1. **The biggest question is still open.** No run has used the big models (26B on .126, gpt-oss-120b or Qwen 27B on the Mac Studio). Every number above is from E4B or 12B on an 8 GB laptop. Several dropped ideas, drafts and voting above all, may flip on a server with parallel slots.
2. **The failures left are wrong logic that compiles.** Mostly state machines and clocked logic. Plus time-outs: 10 of 117 on held-out, nearly all hard FSMs. Literature agrees that FSMs are a weak spot for every model (LLM-FSM).
3. **All time is model time.** About 6 replies per problem at about 10 s each, with 0.4 s of tools. Speed comes from fewer replies, not faster tools.
4. **Built but not scored:** Z2 (waveform table) and F2 (fast start). Z2 is the idea with the best evidence (MAGE debug window, VerilogCoder tracing +11.5).
5. **The benchmark isn't your job.** VerilogEval is small spec-to-module puzzles, possibly in training data. Your daily work is ZCU208 reference updates, Vivado and Vitis projects, and PyRPL. The only industry-style task (old harness easy) scored 0 of 30 with E4B and has not been rerun on 12B or larger.
6. **Breadth over depth since 2026-11-28.** Editor, terminal, sessions, Markdown, MCP library and research connectors are useful, but none of them moves correctness, which is goal 1 in your own words.

## 3. What actually helps local models (evidence, ranked for your setup)

| What | Evidence | Fits a local model because |
|---|---|---|
| Deterministic gates in the loop (compile, lint, synth) | our E4B and 12B gains; synthesis-in-the-loop study | catches exactly the error classes open models make |
| Clear failure explanation: a table of cycles before the first mismatch | MAGE, VerilogCoder (+11.5); our cold testbench found bugs (7 → 1) but the model couldn't use bare FAIL lines | turns "it's wrong" into "here is where" |
| A testbench or reference from a stronger or separate agent | MAGE role separation (83.9 → 93.6); 37 of 39 Codex cold testbenches correct | the small model writes RTL, not the oracle |
| Sampling plus voting by simulation | VRank: +7 to +16 points for open models | needs parallel slots, so test on the servers |
| Few, compound tools, capped tool output, small context | SmallCode, little-coder, our own context work | every saved turn is about 10 s |
| A verified skill memory from passing runs | Verilog-Evolve (skills enter only after a verifier passes) | turns repeated fixes into reusable notes |
| Escalate to a cloud model after N failed tries | SmallCode governor | caps time on the hard FSM tail |
| Read Vivado reports (WNS/TNS, critical warnings) and loop | TimelyHLS, PACT, AMD's Vivado MCP chatbot | parsing is deterministic; the model only decides the fix |

The theme: **the local model writes and repairs, and tools and a stronger agent judge.** Every gain so far came from making feedback more precise, not from asking the small model to think harder.

## 4. Suggested workflow for your daily FPGA work

1. **Spec → executable check first.** A cloud model available at the office (Gemini API or GitHub Copilot) or a Python bit-true model writes the testbench or oracle from the spec. Use generators where they exist: `tb_skeleton`, the register map, and the planned table compiler for K-maps and truth tables.
2. **Local model writes the RTL** in the harness loop: compile → lint/synth gate → simulation against the check → waveform table on a mismatch.
3. **Gate on the office toolchain:** a quick Vivado out-of-context `synth_design` plus a digest of critical warnings, because the office servers have Vivado only, no Yosys.
4. **Escalate after N failed rounds** (for example 3): hand the trace to the Gemini API instead of running into the time-out.
5. **Local models in jobs they're already good at:** TCL and project scripts, register and AXI boilerplate, log and timing-report triage, doc updates, and small edits in PyRPL Python. These need little reasoning and a lot of typing, and they run free and private.

## 5. What the harness should add, in order

1. **Run the big models on the servers** (owner). The commands are in `docs/server.md` and `docs/verilog-eval.md`. Then rerun V (drafts and voting) with parallel slots there.
2. **Score Z2 and F2** (already built): `bash scripts/ar_run.sh ...`, with the commands in `docs/rounds/2026-11-23-autoresearch.md`.
3. **An office track for scoring:** 8 to 10 tasks taken from real ZCU208 and Vitis work, with a reference check and the Vivado gate. Tune on it alongside VerilogEval.
4. **A `vivado_check` tool:** out-of-context synthesis plus a parsed digest (critical warnings, latches, multi-driven nets, WNS) in a few lines, in the fpga agent's loop and in the quality gate.
5. **An escalation step in workflows:** after N failed checks, a `cloud` step, off by default.
6. **A verified skill notes file:** after a passing run, the fix pattern is written to a skill only when the same check passes again. It builds on the memory feature.
7. **Parallel drafts as a server setting:** only when the server reports more than one slot.

## Sources

- Synthesis-in-the-loop evaluation of LLMs for RTL: https://arxiv.org/abs/2603.11287
- Verilog-Evolve: https://arxiv.org/abs/2605.26498
- ChipCraftBrain: https://arxiv.org/pdf/2604.19856
- Kolpona: https://arxiv.org/pdf/2611.33973
- ACE-RTL: https://arxiv.org/pdf/2602.10218
- TuRTLe: https://arxiv.org/pdf/2504.01986
- PACT (Vivado timing closure agent): https://arxiv.org/pdf/2608.23602
- TimelyHLS: https://arxiv.org/pdf/2507.17962
- Vivado MCP chatbot guide: https://bard0.com/insights/vivado-chatbot-practical-guide.html
- Harness effect on scores: https://arxiv.org/pdf/2604.00362
- SmallCode: https://github.com/giveen/smallcode
- little-coder: https://github.com/itayinbarr/little-coder
- Earlier notes: `docs/research/2026-11-22-rtl-agents.md` (VRank, MAGE, VerilogCoder)

## 6. What to take from the earlier ZCU208 harness (`Study/ZCU208/engineering-knowledge`, Oct to Nov 2026)

Measured or built there, missing or partial in Agent Bench:

| Item there | Evidence there | Use in Agent Bench |
|---|---|---|
| IP reference: real interface and pin names from the installed IP catalog (`engkb/catalog.py`) | removed guessed-pin errors BD 5-235 and 41-701 on dma and gpio_fifo; held-out net effect a tie | a `ip_pins` tool for block-design edits |
| IP reference trim: only the interfaces the request names | task card 61-65% smaller | same tool, trimmed by default |
| Native Tcl error header plus nearby context in repair feedback | built in v4, not measured | hint extractor for Vivado batch failures |
| "Model only writes code, orchestrator does the rest" | E4B: tool-using session failed, one-shot spec passed (`meas_counter`, n=1) | a one-shot design step for small models in workflows |
| Held-out task `asg_scope_rf` (reference 1.0, testbench mutation score 35/38, base 0.029) | grader private, leak checks | the first office-track task, scored without reading its traces |
| PyRPL-style `asg_scope_pyrpl` design (tb 11/11 and 12/12, OOC 250 MHz met) | your own reference | a not-held-out office task to tune on |
| `packs/zcu208.json`: SDT Device ID, bare-metal ELF build, RFDC clocking topics | authored | a personal ZCU208 skill |
| `tools/rfdc_explore`: RFDC clocking rules | authored | a command tool or a skill |
| `checks/`: `bd_validate.tcl`, `vitis_elf.py`, `project_vitis.py` | used by the coordinator | project.json commands for the ZCU208 workflow |
| One Vivado job at a time (grade lock) | fixed hung grades in the aborted asg_scope_rf run | a lock around Vivado command tools |
| Experience library: candidate → probe → held-out → confirmed or rejected | in use | the rule for the verified skill notes in section 5 |
| PLAN_V5 S1 to S8 gates (only S1 has gate results) | most not run | S3 (best-of-N), S4 (failure summary), S6 (waveform slice) match Agent Bench's open ideas; don't build them twice |
