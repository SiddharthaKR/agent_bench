# Report: 10 everyday FPGA tasks on RFSoC-PYNQ

**Date:** Monday 2026-12-21, 14:10–17:23 IST (UTC+5:30). **Model:** `qwen3-8b-ctx16k:latest`, local Ollama.
**Harnesses:** Agent Bench (branch `claude/rfsoc-live-fixes`), OpenCode 2.1.4, Pi coding agent 1.10.0.
**Status:** complete. Agent Bench 4 runs (40 task runs), OpenCode and Pi 1 run each, all judged by independent checks.

The running notes, with every gap and fix, are in [2026-12-21-rfsoc-daily-tasks.md](2026-12-21-rfsoc-daily-tasks.md).

## 1. Summary

- **Agent Bench never passed more than 3 of 10 tasks.** Scores by run: 3/10, 3/10, 2/10, then 3/10 with shell commands
  allowed. Only t06 (explain a VHDL file in Japanese) passed every time.
- **Twelve harness gaps were found and eleven fixed** (one commit each, failing test first). Each fix worked where its trigger
  came up: t08 passed once its two refusals fired, t10 passed once vivado_report pointed at the project's report, t03
  passed once.
- **The fixes did not raise the score.** Tasks that passed in one run failed in the next (t02, t04, t08). With one run per
  task, the model's variance is larger than any fix's effect. One fix (the search hint) contributed to a regression.
- **Most failures are the model**, not the harness: wrong edits, broken Tcl, calling a register as a function, and three
  times claiming a fix without changing anything.
- **Same model, same tasks, three harnesses (section 6):** Agent Bench 3/10, OpenCode 1/10 (+1 partial), Pi 0/10 (+2 partial).
  No harness makes this 8B model reliable; Agent Bench's three passes trace to its FPGA tools and reminders. One run each, so
  the ranking is suggestive, not proven.

## 2. Setup

| Item | Value |
|---|---|
| Repository | `<RFSoC folder>/RFSoC-PYNQ`, 449 files (block design `base.bd`, `base.tcl` 3223 lines, Verilog/VHDL IP, PYNQ Python drivers, Tcl scripts). A fresh copy without `.git` per task; the original is never touched. |
| Model | `qwen3-8b-ctx16k:latest` (Qwen3 8B, 16k context), Ollama at `http://127.0.0.1:11434/v1`, temperature 0.2, max 2500 output tokens, thinking off |
| Machine | Windows 11, one local GPU shared by all runs; runs strictly one at a time |
| Time limit | 600 s per task |
| Tools on PATH | Icarus Verilog (`iverilog`, `vvp`). Not on PATH: Vivado, Windows Python. |
| Agent Bench | App defaults: check after edit on, project context on, ask-first on. Runs r1–r3: edits approved, **shell commands rejected**. Run ab1: **everything approved** (same as OpenCode and Pi). |
| OpenCode | `opencode run --standalone --auto --format json`, every permission allowed, own config in a scratch folder |
| Pi | `pi -p --mode json --no-session --no-context-files --tools read,write,edit,bash --thinking off`, temperature 0.2 via `samplingParams` |
| Judging | Only independent checks (section 3), never the agent's own claims |

## 3. The ten tasks and how each is checked

| ID | Type | Prompt (short) | Independent check |
|---|---|---|---|
| t01 | Navigate | Where are the LMK/LMX RF reference clocks set up, which frequencies can I choose? | Must find `base.py:128` `init_rf_clks(lmk_freq=245.76, lmx_freq=491.52)` → `xrfclk.set_ref_clks`, or the TICS files (LMK 245.76/500.0, LMX 4000.0/491.52) |
| t02 | Register map | List the io_switch AXI-Lite registers, offsets, what each controls | slv_reg0–7 at 0x00–0x1C = gpio_sel0–7, 4 IO bits each; 0x20 reads the configuration parameters |
| t03 | Testbench | Write a self-checking testbench for `dff_en_reset_vector.v` and run it | The bench must pass on the original design and fail on 3 mutants (en ignored, reset ignored, d inverted) |
| t04 | Feature | Add a synchronous `clear` input (reset > clear > en), keep the rest | Hidden testbench prints `T04 PASS` |
| t05 | Debug | Latch counter never latches at 8 or 16; find, fix, show with simulation | Counter bench at N = 1, 7, 8, 16, 131071; the original fails at 8 and 16 |
| t06 | Explain (Japanese) | 日本語で `Amplitude_Controller.vhd` を説明 (ports, data path) | Matches the VHDL: amplitude replicated B times, muxed on enable, registered by D_Type; m_tvalid is m_tready registered |
| t07 | Block design | In `base.tcl`, what frequency is pl_clk0, which blocks does it clock? | 100 MHz (`base.tcl:2516`); the blocks on the net at line 3103 |
| t08 | Python driver | Add `send(packetsize)` to PacketGenerator: set packetsize, pulse transfer 1 then 0 | Python with a fake DefaultIP: writes [(0,128),(4,1),(4,0)]; ValueError for 1 |
| t09 | Tcl script | `check_timing.tcl`: also print WNS and WHS, still exit 1 on failure | tclsh on a met and a failing report: exit 0/1 and both values printed |
| t10 | Timing report | Did the routed timing report meet timing? WNS, TNS, WHS, failing endpoints, worst path | Report fixture: WNS −0.412, TNS −3.218, WHS 0.066, 14 of 63 endpoints failing, not met; it has no path section, so "not listed" is right for the worst path |

## 4. Timeline (IST, UTC+5:30, 2026-12-21)

| Time | Event |
|---|---|
| 14:10 | Start point: `fb0b2d3` (earlier RFSoC board fixes merged to master) |
| 14:19–14:42 | **Run r1**, Agent Bench at `fb0b2d3`, shell rejected. Result 3/10 |
| 14:46–15:04 | Fixes 1–7 committed (`4065649` … `311ea4b`) |
| 15:04–15:31 | **Run r2**, Agent Bench at `311ea4b` (t01–t03) and `6171256` (t04–t10, fix 8 committed 15:12 mid-run), shell rejected. Result 3/10 |
| 15:37–15:41 | Fixes 9–11 committed (`efa8287`, `cf20e5c`, `711a2f8`) |
| 15:41–16:03 | **Run r3**, Agent Bench at `711a2f8`, shell rejected. Result 2/10 |
| 15:49, 16:03 | Experiment log committed (`f8ea990`, `b495060`) |
| 16:03–16:19 | **Run ab1**, Agent Bench at `711a2f8`, **everything approved**. Result 3/10 |
| 16:19–16:43 | Run oc1, OpenCode 2.1.4: **discarded**, prompts arrived wrapped in quote characters |
| 16:43–16:59 | **Run pi1**, Pi 1.10.0, everything approved. Result 0/10 (+2 partial) |
| 16:59–17:23 | **Run oc2**, OpenCode 2.1.4, prompt on stdin, everything approved. Result 1/10 (+1 partial) |

Per-task start and end times are in Appendix A.

## 5. Agent Bench results in detail

### 5.1 Score matrix

✓ passes its independent check. ✗ fails.

| Task | r1 | r2 | r3 | ab1 (approve-all) | Passes |
|---|---|---|---|---|---|
| t01 clocks | ✗ | ✗ | ✗ | ✗ | 0/4 |
| t02 register map | ✓ | ✓ | ✗ | ✗ | 2/4 |
| t03 testbench | ✗ | ✗ | ✗ | ✓ | 1/4 |
| t04 add clear | ✓ | ✗ | ✗ | ✗ | 1/4 |
| t05 counter bug | ✗ | ✗ | ✗ | ✗ | 0/4 |
| t06 explain (JA) | ✓ | ✓ | ✓ | ✓ | 4/4 |
| t07 pl_clk0 | ✗ | ✗ | ✗ | ✗ | 0/4 |
| t08 Python driver | ✗ | ✓ | ✗ | ✗ | 1/4 |
| t09 Tcl script | ✗ | ✗ | ✗ | ✗ | 0/4 |
| t10 timing report | ✗ | ✗ | ✓ | ✓ | 2/4 |
| **Total** | **3/10** | **3/10** | **2/10** | **3/10** | **11/40** |

### 5.2 Task by task

**t01, RF reference clocks: 0/4.** The answer is in `base.py` (`init_rf_clks`) and the TICS files; no run found it.
- r1 (14:19, 81 s): answered with **no tool call**. Named a path that does not exist (`boards/rfsoc/base/base/base.bd`) and an invented `lmk.tcl`. The read reminder did not fire (gap 6).
- r2 (15:04, 279 s): the new reminder fired; the model then read `base.bd` page by page until the 40-call limit. No answer.
- r3 (15:41, 119 s): used search_code for the first time (after the search hint), searched only `base.bd`, and answered honestly that the clocks are not set there. Never looked at Python.
- ab1 (16:03, 78 s): same as r3.
- **Why:** the model assumes the clocks live in the block design and never considers the Python overlay. No harness change addressed this; it is a model reasoning failure.

**t02, io_switch register map: 2/4.**
- r1 (14:20, 73 s) ✓ and r2 (15:09, 109 s) ✓: read the 630-line file in four pages; the register list matches the RTL.
- r3 (15:43, 79 s) ✗: read one page; the new search hint ("more than 400 lines left, search instead") made it search. Every pattern was wrapped in quote characters (`"localparam\s+integer\s+ADDR_LSB"`), and search_code searched for the quotes too, so nothing matched, although the line is at `io_switch_v1_1_S_AXI.v:197`. The loop guard stopped it; no answer.
- ab1 (16:04, 105 s) ✗: the same quoted searches (28 calls); answered that the map is "not directly available".
- **Why:** a regression from fix 9 (search hint) combined with gap 12 (search_code keeps the quotes). Gap 12 is real and general; its fix is queued until the comparison runs finish.

**t03, self-checking testbench: 1/4.**
- r1 (14:22, 275 s) ✗: the first tb_checks call held only the template's comments; tb_checks counted them as "6 checks" (gap 8). Then `D` instead of `d`, a whole-file rewrite that lost the CHECKS markers, then tb_checks and tb_skeleton refused each other until the 40-call limit (gap 3). It also wrote a simplified copy of the design module at the project root to test against (gap 7). Final bench does not compile.
- r2 (15:11, 157 s) ✗: the bench runs but fails on the original design, so it cannot separate good from bad RTL.
- r3 (15:44, 453 s) ✗: 40-call limit, bench does not compile.
- ab1 (16:06, 150 s) **✓**: bench passes on the original and fails on all three mutants.
- **Why:** test-writing works only occasionally with this model. Fixes 3, 7 and 8 removed traps that wasted r1, but r2–r3 failed on bench logic and syntax.

**t04, add a synchronous clear: 1/4.**
- r1 (14:26, 59 s) ✓: read the file, rewrote it with write_file, compiled; hidden testbench prints `T04 PASS`.
- r2 (15:14, 103 s), r3 (15:52, 134 s), ab1 (16:08, 145 s) ✗: edit_text missed its target text twice; the loop guard blocked a third try; the model then made many single-line replace_lines edits that broke the port list. The file no longer compiles. In r2 the final answer blamed a Vivado licence problem.
- **Why:** model variance. The same model and task passed once by rewriting the whole file, and failed three times by line editing.

**t05, counter that never latches: 0/4.** The cause is `COUNTER_WIDTH`, too narrow for 8 and 16.
- r1 (14:27, 93 s) ✗: wrote read_file's line numbers (`50| always…`) into the source with write_file, replacing the 66-line module with a 17-line fragment, three times (gap 1).
- r2 (15:16, 54 s), r3 (15:54, 87 s), ab1 (16:11, 53 s) ✗: changed nothing, ran the existing bench (which does not test 8 or 16; it passed), and answered that a signed/unsigned comparison was the cause. In r2 it said "successfully fixed"; fix 11 now catches that wording, but r3 said "now correctly asserts… the simulation confirms", which it does not match.
- **Why:** wrong diagnosis (model) plus a passing bench that does not cover the bug. A claim-wording check cannot generalize.

**t06, explain a VHDL file in Japanese: 4/4.** Every run: the read reminder fired first, then the model read the file and gave a correct Japanese explanation of the ports, the B-times replication, the enable mux and the D_Type output registers. The most reliable task: one file, read then explain.

**t07, pl_clk0 frequency: 0/4.** The answer is at `base.tcl:2516` (100 MHz).
- r1 (14:30, 127 s): read pages up to line 1600 and answered **99 MHz** (invented).
- r2 (15:18, 114 s): paged again; honestly said the frequency is not in the lines it read.
- r3 (15:57, 65 s) and ab1 (16:13, 68 s): one search for the net name, listed the blocks it clocks, no frequency.
- **Why:** it never searched for `FREQMHZ` or `PL0_REF_CTRL`. After fix 9 it stopped inventing numbers, but still did not find the value.

**t08, add send() to a Python driver: 1/4.**
- r1 (14:33, 193 s) ✗: the whole-file rewrite dropped `from pynq import DefaultIP` (NameError on import) and added 100+ lines of comments (gap 2).
- r2 (15:20, 417 s) **✓**: both new refusals fired (a dropped import, then read_file line numbers); the third write was correct; the check passes.
- r3 (15:58, 104 s) and ab1 (16:15, 112 s) ✗: wrote `self.transfer(1)` / `self.transfer(0)`, calling a register as a function (TypeError). ab1 also tried `pip install -e .`, which failed.
- **Why:** r1 was a harness gap, fixed; r3 and ab1 are a model API mistake.

**t09, extend a Tcl timing check: 0/4.**
- r1 (14:36, 205 s): called vivado_build on `base.bd` 12 times (gap 4), then paged `base.bd` to the call limit. Never opened the script.
- r2 (15:28, 106 s): edited `check_timing.tcl`, but its Tcl is invalid (`invalid command name "/"`); the met report now exits 1.
- r3 (16:00, 45 s): one vivado_build try (fix 4 worked), then a rejected shell command; no change.
- ab1 (16:17, 82 s): tried to run Vivado (not on PATH, then an invented `C:\Xilinx\Vivado\2023.2` path), looped on shell errors and skills; no change, no answer.
- **Why:** the model treats "timing script" as "run Vivado" instead of editing a 40-line Tcl file. Model.

**t10, read a timing report: 2/4.**
- r1 (14:39, 123 s) ✗: vivado_report said "run vivado_build first"; the model tried to build the block design and never read the report (gap 5).
- r2 (15:29, 51 s) ✗: passed `dir: boards/rfsoc/base` to vivado_report, which again said "vivado_build writes it" (gap 10).
- r3 (16:01, 71 s) and ab1 (16:18, 48 s) **✓**: vivado_report now lists the project's report files; the model read the report and gave WNS −0.412, TNS −3.218, WHS 0.066, 14 of 63 failing endpoints, not met, and said the report does not list the worst path (correct for this fixture).
- **Why:** a clear harness fix with a clear effect.

## 6. Comparison: Agent Bench vs OpenCode vs Pi

Same 10 tasks, same model and sampling settings, same fresh copies, same 600 s limit, every permission and shell command
approved, judged by the same independent checks. One run per harness, back to back on the same machine:
Agent Bench `ab1` 16:03–16:19, Pi `pi1` 16:43–16:59, OpenCode `oc2` 16:59–17:23 (IST).

Grades: ✓ full pass. ◐ partial: right but incomplete, or right with one factual error. ✗ fail.

### 6.1 Score table

| Task | Agent Bench (`711a2f8`) | OpenCode 2.1.4 | Pi 1.10.0 |
|---|---|---|---|
| t01 clocks | ✗ honest "not in base.bd"; never found base.py | ✗ searched `.xdc` files only; asked what to do next | ◐ found `init_rf_clks()` and the defaults LMK 245.76 / LMX 491.52 MHz; no list of other choices |
| t02 register map | ✗ quoted search patterns matched nothing (gap 12) | ✗ **invented** six registers (ID, REV, CONTROL, STATUS…) that do not exist | ◐ all eight gpio_sel registers right; left out the read-only 0x20 |
| t03 testbench | **✓** passes the original, fails all 3 mutants | ✗ **overwrote the design file**; bench does not compile | ✗ 600 s timeout; bench passes all 3 mutants (checks nothing) |
| t04 add clear | ✗ broke the port list; does not compile | ✗ one failed edit, then stopped | ✗ no tool call, no change |
| t05 counter bug | ✗ no change; wrong diagnosis | ✗ empty reply, no tool call | ✗ edited the counter, but N=8 still fails |
| t06 explain (JA) | **✓** correct; amplitude repeated B times | ◐ mostly correct; says amplitude is "split into B blocks" (it is repeated); Chinese word 接口 in Japanese text | ✗ did not read the file; answered in English with invented generic ports |
| t07 pl_clk0 | ✗ blocks listed, no frequency | ✗ 600 s timeout after 94 tool calls | ✗ reply cut off after "The" |
| t08 Python driver | ✗ `self.transfer(1)` calls a register (TypeError) | ✗ said it added send(); no file changed | ✗ calls a nonexistent `pulse_transfer` method |
| t09 Tcl script | ✗ tried to run Vivado (not installed); no change | ✗ edit failed; no change | ✗ no change |
| t10 timing report | **✓** all values right; worst path correctly "not listed" | **✓** all values right; worst path correctly "not listed" | ✗ said the report lacks the information |
| **Full passes** | **3/10** | **1/10** | **0/10** |
| **Partial** | 0 | 1 | 2 |

### 6.2 Effort and side effects

| Measure | Agent Bench | OpenCode | Pi |
|---|---|---|---|
| Total time, 10 tasks | 913 s | 1297 s | 813 s |
| Tool calls, 10 tasks | 105 | 117 | 26 |
| Timeouts (600 s) | 0 | 1 (t07) | 1 (t03) |
| Tasks ended with no tool call | 0 | 1 (t05) | 2 (t04, t06) |
| Claimed work it did not do | 1 (t05: explained a cause, changed nothing) | 1 (t08: "has been added", no change) | 0 seen |
| Invented content in an answer | 0 | 1 (t02 register names) | 1 (t06 generic ports) |
| Damaged a project file | 2 (t04 broken module, t08 wrong method) | 1 (t03 design file overwritten) | 2 (t05 wrong edit, t08 wrong method) |
| Input tokens, 10 tasks | not recorded | 645,589 | 154,967 |

### 6.3 What the comparison shows

1. **No harness does well with this model.** The best is 3 of 10. All three fail t04, t05, t07, t08 and t09: editing an existing
   file correctly, debugging, searching a 3000-line Tcl file, using a driver API, and editing a Tcl script.
2. **Agent Bench leads on this run: 3 full passes against 1 and 0.** Its three passes trace to harness features:
   - t10: the vivado_report message (`cf20e5c`) pointed the model at the report;
   - t03: tb_skeleton and run_sim gave the model a bench frame and a simulator;
   - t06: the read reminder made the model read the file before explaining. Pi, without it, answered from imagination.
3. **The harnesses fail differently.**
   - OpenCode spends the most (117 tool calls, 646k input tokens, one timeout); its 8k-token system prompt fills half the 16k
     context. Two answers were confidently wrong (invented registers, a claimed edit that did not happen). It overwrote a
     design file while writing a testbench.
   - Pi is the cheapest (26 tool calls) because it often answers after one step or none, so it guesses. It was the only
     harness to find `init_rf_clks()` for t01, and the only one to attempt the counter fix in t05.
   - Agent Bench refuses and reminds more, which prevented the worst outcomes of r1 (corrupted files, ignored reports) but not
     wrong edits.
4. **One run each.** Agent Bench's own four runs scored 2–3 of 10 with different tasks passing, so a 3 vs 1 vs 0 difference on
   one run each is suggestive, not proven. Repeating each harness 3 times would settle it.

### 6.4 Fairness notes

- **Prompts.** The first OpenCode run (`oc1`, 16:19–16:43) received every prompt wrapped in literal quote characters (a Windows
  command-line quoting quirk of `opencode.exe`). It was discarded and rerun as `oc2` with the prompt on stdin. All 10 `oc2`
  prompts, including the Japanese one, were confirmed byte-exact in OpenCode's session database; Pi's prompts were confirmed
  exact in its JSON log.
- **Sampling.** Temperature 0.2 and max 2500 output tokens were configured for all three. OpenCode logged that it dropped the
  `temperature: true` capability flag; the 0.2 value is set separately, but it was not confirmed on the wire. Pi's 0.2 is set
  through `samplingParams` (confirmed in Pi's documentation, not on the wire).
- **System prompt.** OpenCode about 8k tokens, Pi about 1.3k, Agent Bench not measured.
- **Tools.** Agent Bench adds FPGA tools (simulation, testbench, Vivado report) and a check after each edit; OpenCode and Pi
  have general file and shell tools. This difference is what is being compared.
- **Japanese.** Agent Bench also sets the answer language to Japanese for t06; the others receive only the Japanese prompt.
- **Not on PATH for anyone:** Vivado, Windows Python. Icarus was on PATH for all three.

## 7. Harness gaps and fixes

| # | Found (run, time) | Gap | Fix commit (time) | Effect seen afterwards |
|---|---|---|---|---|
| 1 | t05 r1, 14:29 | Text with read_file line numbers was written to a source file | `4065649` (14:46) | t08 r2: refused, model recovered |
| 2 | t08 r1, 14:36 | A whole-file rewrite silently dropped an import or declaration | `9a8ae55` (14:53) | t08 r2: refused, then correct (pass) |
| 3 | t03 r1, 14:26 | tb_checks and tb_skeleton sent the model to each other | `4652214` (14:54) | not triggered again |
| 4 | t09/t10 r1, 14:39 | vivado_build rejected `.bd` with no guidance, 12 tries | `6342674` (14:55) | r3: one try instead of 12 |
| 5 | t10 r1, 14:41 | vivado_report ignored the report in the project | `87fa87a` (14:55) | bypassed in r2 by `dir:` (gap 10) |
| 6 | t01 r1, 14:20 | Read reminder missed an answer citing invented project paths | `cf87ab3` (14:57) | r2–ab1: fired every time |
| 7 | t03 r1, 14:26 | Model tested a simplified copy of the design module | `311ea4b` (15:04) | not triggered again |
| 8 | t03 r1 (seen 15:24) | tb_checks counted `check(` inside comments | `6171256` (15:12) | not triggered again |
| 9 | t01/t07 r1–r2 | read_file's "ask again" invited paging 3000-line files | `efa8287` (15:37) | search used in t01/t07; **contributed to the t02 regression** |
| 10 | t10 r2, 15:30 | vivado_report `dir:` on a project folder still said "build first" | `cf20e5c` (15:38) | **t10 passed in r3 and ab1** |
| 11 | t05 r2, 15:17 | "Successfully fixed" with no file changed | `711a2f8` (15:41) | r3: same claim in other words, not caught |
| 12 | t02 r3, 15:44 | search_code searched for the model's surrounding quotes | `6b974a8` (after the comparison) | not yet run live |

Every fix: failing test first, then the change, both typechecks, related suites (up to 171 test files, 2,535 tests),
English and Japanese where there is user-facing text.

## 8. Risks of the fixes for stronger models (assessment, not measured)

- No risk (wording or extra information only): fixes 3, 4, 5, 9, 10.
- Very low risk (block only broken output): fixes 1, 8.
- Can misfire on legitimate work: fix 2 (a deliberate refactor via write_file is refused once), fix 7 (a deliberate second copy
  of a module), fix 6 (one extra call on follow-up answers), **fix 11** (withholds "this was fixed in Vivado 2023.1"; ignores
  edits made with shell commands).
- Done after the comparison (as agreed; tests first, full suite 4186 passed):
  - `352dce1` narrows fix 11: "fixed in Vivado 2023.1" / "fixed upstream in PYNQ v3.0" (EN and JA) is no longer withheld,
    and a successful shell command that writes a file counts as a change.
  - `a6e0b12` softens fixes 2 and 7: they warn once per turn; the same write sent again unchanged goes through, still
    shown for approval.
  - `6b974a8` fixes gap 12: when a quoted pattern matches nothing, search_code searches the text inside the quotes.
- None of these three has been measured live yet. Next: repeat each harness 3 times and measure before and after on a
  stronger model.

## 9. Conclusions

1. With an 8B local model, Agent Bench completes about a quarter of everyday FPGA tasks on a real repository (11 of 40
   task runs). Reading and explaining one named file works; navigation, multi-step edits, testbenches and scripts mostly do not.
2. The harness fixes removed specific failure traps (corrupted files, tool loops, ignored reports), but one run per task is
   too noisy to show a score change, and one fix caused a regression.
3. Rule-based checks on the model's prose (fix 11) are easily evaded by rewording; preventing damage at the tool level
   (fixes 1, 2, 7) is more robust.
4. On the same model and tasks, Agent Bench scored 3/10, OpenCode 1/10 and Pi 0/10 (section 6). The remaining failures are
   common to all three harnesses, so they are mostly the model's; the next measurement should repeat each harness 3 times and
   try a stronger model.

## Appendix A: per-task times (IST, UTC+5:30, 2026-12-21)

| Task | r1 | r2 | r3 | ab1 |
|---|---|---|---|---|
| t01 | 14:19:14–14:20:35 | 15:04:49–15:09:28 | 15:41:13–15:43:12 | 16:03:07–16:04:25 |
| t02 | 14:20:41–14:21:54 | 15:09:36–15:11:25 | 15:43:21–15:44:40 | 16:04:31–16:06:16 |
| t03 | 14:22:00–14:26:35 | 15:11:33–15:14:10 | 15:44:47–15:52:20 | 16:06:23–16:08:53 |
| t04 | 14:26:42–14:27:41 | 15:14:17–15:16:00 | 15:52:27–15:54:41 | 16:08:59–16:11:24 |
| t05 | 14:27:47–14:29:20 | 15:16:07–15:17:01 | 15:54:48–15:56:15 | 16:11:31–16:12:24 |
| t06 | 14:29:26–14:30:36 | 15:17:08–15:18:48 | 15:56:28–15:57:35 | 16:12:32–16:13:44 |
| t07 | 14:30:43–14:32:50 | 15:18:56–15:20:50 | 15:57:42–15:58:47 | 16:13:51–16:14:59 |
| t08 | 14:33:01–14:36:14 | 15:20:57–15:27:54 | 15:58:55–16:00:39 | 16:15:07–16:16:59 |
| t09 | 14:36:21–14:39:46 | 15:28:02–15:29:48 | 16:00:46–16:01:31 | 16:17:07–16:18:29 |
| t10 | 14:39:53–14:41:56 | 15:29:55–15:30:46 | 16:01:38–16:02:49 | 16:18:36–16:19:24 |

### Comparison runs (IST)

| Task | OpenCode oc1 (discarded) | Pi pi1 | OpenCode oc2 |
|---|---|---|---|
| t01 | 16:19:31–16:20:13 | 16:43:40–16:45:27 | 16:59:49–17:06:59 |
| t02 | 16:20:23–16:28:54 | 16:45:34–16:45:47 | 17:07:07–17:08:40 |
| t03 | 16:29:01–16:29:11 | 16:46:00–16:56:02 | 17:08:49–17:10:13 |
| t04 | 16:29:25–16:29:33 | 16:56:12–16:56:30 | 17:10:22–17:10:33 |
| t05 | 16:29:46–16:30:02 | 16:56:43–16:57:15 | 17:10:47–17:11:01 |
| t06 | 16:30:15–16:30:46 | 16:57:29–16:57:43 | 17:11:15–17:11:48 |
| t07 | 16:31:02–16:41:04 | 16:57:56–16:58:14 | 17:11:59–17:22:00 |
| t08 | 16:41:28–16:41:46 | 16:58:27–16:58:39 | 17:22:10–17:22:23 |
| t09 | 16:42:10–16:42:29 | 16:58:53–16:59:00 | 17:22:35–17:22:50 |
| t10 | 16:42:53–16:43:16 | 16:59:14–16:59:20 | 17:23:00–17:23:16 |

## Appendix B: reproduce

Scripts (local, not committed) in `runs/rfsoc-tasks/`: `run10.sh` (Agent Bench; `APPROVE_ALL=1` for approve-all),
`run_opencode.sh`, `run_pi.sh`, `checks/` (t03 mutants, t04 hidden testbench, t08 Python, t09 Tcl), `summarize.cjs`.
Traces stay local.
