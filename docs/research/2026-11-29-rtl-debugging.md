# RTL debugging: what the 2026 literature and practice say (read 2026-11-29)

From a web search; numbers are as the authors report them, not re-checked. Snippet-level reading only.

## Agentic RTL debugging (papers)
- **RTLDetective** (arXiv 2611.31709, Nov 2026): signal dependency graph from the RTL + failure information from waveform traces; a Localizer agent predicts how internal signals *should* behave, a Debug agent repairs. Key point: whole RTL files and waveforms overwhelm the model's context; a **compact waveform context** around the failure is what works. https://arxiv.org/abs/2611.31709
- **VeriPilot** (arXiv 2606.23759): golden reference model + **backward tracing over aligned dependency graphs** to localize, then LLM patch. https://arxiv.org/html/2606.23759
- **R3A**: multi-agent fault localization and an "agent–debugger interface" that bridges text, code and waveform. https://www.researchgate.net/publication/397983866
- **Survey** (arXiv 2610.10580): localization = narrowing a failure to suspicious modules, blocks, signals or assignments; 25 papers. https://arxiv.org/html/2610.10580
- **Location is Key** (arXiv 2409.15186): LLM functional bug localization in Verilog. https://arxiv.org/pdf/2409.15186

## Benchmarks and how open models do
- **HWE-Bench** (arXiv 2604.14709): 417 real bug tasks from OpenTitan, Caliptra, XiangShan, Ibex, CVA6, Rocket Chip; best agent 70.7 % resolved; the gap between proprietary and open models is **larger than on software benchmarks**. https://arxiv.org/html/2604.14709
- **HWFixBench**: 1,481 fixes from 12 open hardware projects. https://par.nsf.gov/servlets/purl/10631598
- **VeriBugBench** (arXiv 2609.18022): 19 executable mutation operators from 45 projects. https://arxiv.org/pdf/2609.18022
- **Benchmarking LLMs for Verilog design flows** (arXiv 2607.22759): no open-source model handles complex state machines reliably **without explicit structural scaffolding**. https://arxiv.org/pdf/2607.22759
- **Open-source formal repair** (arXiv 2607.28877): repair guided by counterexample traces from open-source formal tools. https://arxiv.org/pdf/2607.28877

## Practice (FPGA bring-up)
- OpenTitan's guide: more software logging first, then **reproduce in RTL simulation**, and only then ILA on the FPGA. https://opentitan.org/book/doc/contributing/fpga/debugging_with_ila.html
- Signals optimized away by synthesis cannot be probed: mark them `MARK_DEBUG`, check with `list_debug_signals`; ILA clock must be free-running; sync signals from other clock domains; probe control signals (FSM state, valid/ready) generously, data selectively. https://raw.githubusercontent.com/LNC0831/oh-my-fpga/main/skills/ila-hw-debug/SKILL.md, AMD UG994 https://docs.amd.com/r/en-US/ug994-vivado-ip-subsystems/Synthesize-the-Design-and-Insert-the-ILA-Core

## What this means for Agent Bench
1. **Reproduce in simulation first** (OpenTitan, our own reasoning): matches the planned debug workflow; the "must fail first" gate keeps the reproducer honest.
2. **Compact waveform window, not whole waves** (RTLDetective, MAGE, VerilogCoder): exactly Z2 and `wave_window`/`wave_find`; keep it.
3. **Backward tracing from the failing output through the signal's drivers** (VeriPilot, RTLDetective): a new tool worth building — `trace_drivers(signal)` from the repo map / a light Verilog parse: which assignments drive it, from which signals, recursively, a few levels; combined with `wave_find` it walks back to the first stage that goes wrong (the "output is 0000" case).
4. **"Expected internal behaviour"** (RTLDetective's Localizer): ask the model what a stage *should* show at the failing time before looking at what it does — cheap, one prompt line in the debug skill.
5. **Open models need scaffolding** (two papers): the workflow and tools do the structure; the model only reasons at each step. Consistent with every gain so far.
6. **Board side**: a `MARK_DEBUG` / ILA helper (mark the stage-boundary signals the simulation walk pointed at, check `list_debug_signals`, warn about optimized-away nets from the log digest) fits the "simulation fine, board shows 0000" branch.
