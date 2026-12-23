# Task: write RTL that passes the check

1. Read `spec.md`. The testbench is in `tb/`; you may read it.
2. If `rtl/<top>.sv` does not exist, write it (`<top>` is the module name in `spec.md`). If it exists, keep it: change nothing until `check.tcl` has run once.
3. Call the `rtl_lint` tool. Fix every error it reports.
4. Run exactly: `tclsh check.tcl`
5. If it fails, load the `debug-sim` skill, follow it, make the smallest fix in `rtl/`, and go back to step 3.
6. Make at most 5 repair attempts. If the check still fails, stop and report the last error.

Rules:
- Only write files under `rtl/`. Never edit `spec.md`, `tb/`, `check.tcl` or `.opencode/`.
- Implement the spec, not just the tested values. If the spec and testbench disagree, stop and say so.
- Say it passed only if the last run of `tclsh check.tcl` printed `CHECK PASSED`. Quote the `PASS` line.
- If the tool, the skill or the check could not run, say that. Do not guess the result.
- End with: result, number of repair attempts, files written, whether you used `rtl_lint` and `debug-sim`, and that this is simulation only.
