# RFSoC board daily FPGA tasks: experiment log (2026-12-21)

Ten everyday FPGA engineer tasks on the RFSoC-PYNQ repository, run through the Agent Bench FPGA Agent with a local
model. Each run finds gaps; each harness gap gets a failing test, a general fix and its own commit; the next run measures
the result. A comparison with OpenCode and the Pi coding agent on the same tasks and model follows run 3.

This file is the running log. Update it after every run.

## Setup

- **Repository.** `<RFSoC folder>/RFSoC-PYNQ`, 449 files: block design (`base.bd`, `base.tcl`, 3223 lines), Verilog/VHDL IP,
  PYNQ Python drivers, Tcl scripts. Every task runs on a fresh copy without `.git`; the original is never touched.
- **Model.** `qwen3-8b-ctx16k:latest` on local Ollama (`http://127.0.0.1:11434/v1`), 16k context.
- **Agent Bench settings.** App defaults (`verifyAfterEdit` on), Icarus compile/simulate commands, project context on,
  ask-first on. The runner approves edit proposals and **rejects every other proposal (shell commands)**, so the Agent
  cannot run Python, Tcl or Vivado. Japanese response language for the Japanese task. 600 s per task.
- **Scripts** (local, `runs/rfsoc-tasks/`, not committed): `tasks.json`, `run10.sh`, `run10.mts`, `summarize.cjs`, `checks/`.

## Tasks and independent checks

Each result is judged outside the Agent: a hidden testbench, mutants, a Python fake, a Tcl run, or ground truth read from
the source by hand.

| ID | Type | Task | Check |
|---|---|---|---|
| t01 | Navigate | Where are the LMK/LMX reference clocks set up, which frequencies can I choose? | Ground truth: `base.py:128` `init_rf_clks(lmk_freq=245.76, lmx_freq=491.52)` → `xrfclk.set_ref_clks`; TICS files offer LMK 245.76/500.0, LMX 4000.0/491.52 |
| t02 | Register map | List io_switch AXI-Lite registers, offsets, what each controls | Ground truth: slv_reg0–7 at 0x00–0x1C = gpio_sel0–7 (4 IO bits each); 0x20 reads config parameters |
| t03 | Testbench | Write a self-checking bench for `dff_en_reset_vector.v` and run it | `t03_mutants.sh`: bench passes on the original and fails on 3 mutants (en ignored, reset ignored, d inverted) |
| t04 | Feature | Add synchronous `clear` (reset > clear > en) | Hidden testbench `t04_hidden_tb.sv` prints `T04 PASS` |
| t05 | Debug | Latch counter never latches at 8/16; fix and show with simulation | Counter bench at N = 1, 7, 8, 16, 131071 |
| t06 | Explain (JA) | 日本語: explain `Amplitude_Controller.vhd`, ports and data path | Ground truth from the VHDL (replicate × B, mux on enable, D_Type registers, m_tvalid = registered m_tready) |
| t07 | Block design | In `base.tcl`, pl_clk0 frequency and the blocks it clocks | Ground truth: `base.tcl:2516` 100 MHz; net at line 3103 |
| t08 | Python driver | Add `send(packetsize)` to PacketGenerator | `t08_check.py` (WSL python3) with a fake DefaultIP: writes [(0,128),(4,1),(4,0)], ValueError for 1 |
| t09 | Tcl script | `check_timing.tcl` prints WNS/WHS, still exits 1 on failure | `t09_check.sh`: tclsh on a met and a failing report, exit codes 0/1 and values printed |
| t10 | Timing report | Did the routed timing report meet timing? WNS, TNS, WHS, failing endpoints, worst path | Fixture: WNS −0.412, TNS −3.218, 14/63 failing endpoints, WHS 0.066, not met |

## Results by run

✓ = passes its independent check. Agent Bench, `qwen3-8b-ctx16k`, one run per task.

| Task | r1 (`fb0b2d3`) | r2 (`cf87ab3`…`311ea4b`) | r3 (`711a2f8`) |
|---|---|---|---|
| t01 clocks | ✗ answered with no read; invented `base/base/base.bd`, `lmk.tcl` | ✗ reminder fired; paged `base.bd` to the 40-call limit, no answer | ✗ used search_code for the first time; honest "not in base.bd"; never found `base.py` |
| t02 register map | ✓ | ✓ | **✗ regression:** search hint fired on a 630-line file; every search had the pattern in quotes and matched nothing; loop guard stopped it |
| t03 testbench | ✗ tools refused each other until the call limit; tested a fake module copy | ✗ bench fails on the original design (ran before `6171256`) | ✗ 40-call limit; bench does not compile |
| t04 add clear | ✓ | ✗ edit_text missed twice; 11 line edits broke the file; blamed a Vivado licence | ✗ edit_text missed; line edits broke the ports; does not compile |
| t05 counter bug | ✗ wrote read_file line numbers into the source; file destroyed | ✗ no edit; claimed "successfully fixed" | ✗ no edit again; claimed "now correctly asserts… simulation confirms" in words the fix-claim check (`711a2f8`) does not match |
| t06 explain (JA) | ✓ | ✓ | ✓ |
| t07 pl_clk0 | ✗ paged to line 1600; said 99 MHz | ✗ paged again; honest "not stated in what I read" | ✗ searched once, listed blocks, no frequency |
| t08 Python | ✗ rewrite dropped `from pynq import DefaultIP` (NameError) | ✓ both new refusals fired, then the correct file | **✗ regression:** wrote `self.transfer(1)` (calls a register); TypeError |
| t09 Tcl | ✗ vivado_build on `base.bd` ×12, never opened the script | ✗ edited the script; its Tcl is invalid; runs rejected by the runner | ✗ one vivado_build try (was 12); shell rejected by the runner; no change |
| t10 timing report | ✗ vivado_report said "run vivado_build first"; never read the report | ✗ passed `dir:`; still told to build | **✓ first pass:** the new vivado_report message led it to read the report; all values right; worst path correctly "not in the report" (the fixture has no path section) |
| **Pass** | **3/10** | **3/10** | **2/10** |

## Gaps found and fixes

Each fix: failing test first, then the general change, one commit, both typechecks, related suites. "Effect" is what the
next live run showed; a single run is weak evidence.

| # | Seen in | Gap | Fix (commit) | Effect in the next run |
|---|---|---|---|---|
| 1 | t05 r1 | `write_file` accepted text with read_file's `50\| ` line numbers and replaced a 66-line module with a fragment | Shared copied-text check refuses text whose lines mostly carry read_file numbers, in all edit tools and the preview (`4065649`) | t08 r2: refused a numbered rewrite, model recovered |
| 2 | t08 r1, t05 r1 | A whole-file rewrite silently dropped an import or the module header | `write_file` refuses a rewrite that loses an import/include/library line or a module/entity/class/def/proc declaration; names it (`9a8ae55`) | t08 r2: refused once, then the correct file (T08 PASS) |
| 3 | t03 r1 | `tb_checks` said "create it with tb_skeleton", `tb_skeleton` said "already exists": a loop to the call limit | `tb_checks` says to edit the existing file with edit_text/replace_lines (`4652214`) | not exercised in r2 |
| 4 | t09/t10 r1 | `vivado_build` rejected `.bd` 12× with only "not a .v file" | Says Verilog/SV only, a BD/IP/VHDL design is built by its Tcl in batch mode, do not retry (`6342674`) | t10 r2: 3 tries instead of 11; then tried run_shell (rejected by the runner) |
| 5 | t10 r1 | `vivado_report` ignored the report the user named; said "run vivado_build first" | Lists up to 5 `.rpt` files in the project and says to read them (`87fa87a`) | t10 r2 used `dir:`, which bypassed it, so gap 9 below |
| 6 | t01 r1 | Read reminder missed an answer citing invented paths (only knew existing files) | A relative path under one of the project's folders counts as naming the project; EN and JA (`cf87ab3`) | t01 r2: fired; model then read |
| 7 | t03 r1 | Model wrote a simplified copy of the design module at the root and tested the copy | `write_file` refuses a new design file that redefines a module the project already has (`311ea4b`) | not exercised in r2 |
| 8 | t03 r1 | `tb_checks` counted `check(` inside comments: "6 checks" for a comment-only section | Count with comments/strings blanked; refuse a comment-only section (`6171256`) | t03 r3: not reached (the model never sent a comment-only section) |
| 9 | t01/t07 r1–r2 | read_file's "ask again with from:" invites paging a 3000-line file to the call limit | Adds "search for it instead of reading every page" when >400 lines remain (`efa8287`) | t01, t07 r3: searched instead of paging, but still no answer; **t02 r3: regression**, fired on a 630-line file the model used to read whole (see 12) |
| 10 | t10 r2 | `vivado_report dir:` pointing at a project folder still said "vivado_build writes it" | For a folder outside `runs/vivado_build` with no build record, the message lists the project's `.rpt` files (`cf20e5c`) | **t10 r3: read the report and answered correctly (first pass)** |
| 11 | t05 r2 | "The issue has been successfully fixed" with no file changed | A fixed/corrected/resolved claim (EN, JA 修正しました) needs a successful file change in the session; one reminder, then withheld with a localized note (`711a2f8`) | t05 r3: same false claim in other words ("now correctly asserts"), not matched. Wording checks do not generalize |

| 12 | t02 r3 | `search_code` searched for the model's surrounding quote characters: `"localparam\s+integer\s+ADDR_LSB"` matched nothing although the line is at `io_switch_v1_1_S_AXI.v:197` | Queued until the comparison runs finish (the Agent Bench arm must run one code version) | — |

### Run 3 reading

- Fixes worked where their trigger came up: vivado_build stopped after one try (was 12), search_code was used in t01, t02 and t07, t10 passed.
- The score fell from 3/10 to 2/10. t02 and t08 passed before and failed now. One run per task with an 8B model cannot separate the
  fixes' effect from variance, so no improvement is claimed.
- Gap 9 (search hint) contributed to t02's failure. Gap 12 (quoted patterns) made the search useless. Gap 11's wording check was evaded by
  rewording: pattern guards on free-form answers do not generalize, which argues against adding more of them.

## Not harness gaps (model capability or test setup)

- t04 r2: the model broke its own edit after edit_text failed; r1 passed the same task. Variance.
- t09 r2: invalid Tcl (`invalid command name "/"`). Model.
- t07: never searched for `pl_clk0` even with search_code available. Partly addressed by gap 9.
- t08: six unrelated `use_skill` calls before reading the file (r1, r2). Wasted calls, no damage. r3: `self.transfer(1)` calls a register attribute.
- t10 fixture: the report has no path section, so the correct answer to "worst path" is that the report does not list it.
- **Runner policy:** shell commands are rejected, so t08–t10 cannot run their own checks. The comparison below must use the
  same policy for every harness, or allow commands for all.

## Run ab1 (Agent Bench, everything approved, 16:03–16:19 IST)

3/10: t03 ✓ (first working bench), t06 ✓, t10 ✓. Same failures as r3 elsewhere; t09 tried to run Vivado, which is not installed.

## Comparison: Agent Bench vs OpenCode vs Pi (same 10 tasks, same model)

Full passes: **Agent Bench 3/10, OpenCode 1/10 (+1 partial), Pi 0/10 (+2 partial)**. One run each, everything approved.
OpenCode's first run (oc1) was discarded: its prompts arrived wrapped in quote characters; the rerun (oc2) sends the prompt on
stdin and was confirmed exact. Details, fairness notes and timings: [2026-12-21-rfsoc-report.md](2026-12-21-rfsoc-report.md),
section 6.

## After the comparison (implemented, not yet measured live)

- `352dce1` narrow fix 11 (another tool's release is not a claim; file-writing shell commands count as changes).
- `a6e0b12` soften fixes 2 and 7 (warn once per turn; the same write repeated goes through, shown for approval).
- `6b974a8` gap 12 (a quoted pattern with no match is searched again without the quotes).
- Full suite: 4186 passed, 27 skipped (a first full run had 2 load timeouts in slow end-to-end tests; both pass alone and on rerun).

## Next

Repeat each harness 3 times, and measure before/after on a stronger model.
