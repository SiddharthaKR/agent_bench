# Task: write RTL that passes the check

1. Read `spec.md` and `knowledge.md`. The testbench is in `tb/`; you may read it.
2. If `rtl/<top>.sv` does not exist, write it (`<top>` is the module name in `spec.md`). If it exists, keep it and go to step 3.
3. Run exactly: `tclsh check.tcl`
4. If it fails, read the FIRST error or FAIL line, make the smallest fix in `rtl/`, and run the check again.
5. Make at most 5 repair attempts. If the check still fails, stop and report the last error.

Rules:
- Only write files under `rtl/`. Never edit `spec.md`, `tb/` or `check.tcl`.
- Implement the spec, not just the tested values. If the spec and testbench disagree, stop and say so.
- Say it passed only if the last run of `tclsh check.tcl` printed `CHECK PASSED`. Quote the `PASS` line.
- If the check could not run, say that. Do not guess the result.
- End with: result, number of repair attempts, files written, and that this is simulation only, not synthesis or hardware proof.
