#!/usr/bin/env python3
"""Ask OpenCode to write a small RTL module, then simulate it with Icarus Verilog.

  python3 opencode_rtl.py counter.md --top counter --model lmstudio/gpt-oss-120b

Steps:
  1. OpenCode writes rtl/<top>.v from the spec.
  2. A separate OpenCode call writes tb/<top>_tb.v that prints PASS or FAIL,
     unless you give your own testbench with --tb.
  3. iverilog compiles and vvp runs the simulation.
  4. On failure, OpenCode gets the log and fixes the RTL (never the testbench),
     up to --tries attempts.

Exit code 0 means the simulation passed. Only the Python standard library is used.
"""
import argparse
import glob
import os
import shutil
import subprocess
import sys

SIM_SECONDS = 60


def run(cmd, cwd, seconds):
    """Runs a command and returns (exit code, combined output)."""
    try:
        done = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=seconds)
        return done.returncode, (done.stdout or "") + (done.stderr or "")
    except subprocess.TimeoutExpired as error:
        out = (error.stdout or b"").decode() if isinstance(error.stdout, bytes) else (error.stdout or "")
        return 124, out + f"\n(stopped after {seconds} s)"
    except FileNotFoundError:
        return 127, f"{cmd[0]} not found on PATH"


def opencode(args, workdir, message):
    """Sends one message to OpenCode in its own session; it edits files in workdir."""
    cmd = [args.opencode, "run"]
    if args.model:
        cmd += ["-m", args.model]
    if not args.ask:
        cmd.append("--auto")  # let it write files without asking
    cmd.append(message)
    print(f"\n>>> opencode: {message.splitlines()[0][:100]}")
    code, out = run(cmd, workdir, args.seconds)
    if args.verbose or code != 0:
        print(out[-4000:])
    if code != 0:
        sys.exit(f"opencode exited with code {code}.")


def simulate(workdir, top, tb_path):
    """Compiles with iverilog and runs vvp; passes on exit 0, PASS printed and no FAIL or ERROR."""
    sources = sorted(glob.glob(os.path.join(workdir, "rtl", "*.v")) + glob.glob(os.path.join(workdir, "rtl", "*.sv")))
    out_file = os.path.join(workdir, "sim", f"{top}.vvp")
    os.makedirs(os.path.dirname(out_file), exist_ok=True)
    code, log = run(["iverilog", "-g2012", "-Wall", "-s", f"{top}_tb", "-o", out_file, *sources, tb_path], workdir, SIM_SECONDS)
    if code != 0:
        return False, "Compile failed:\n" + log
    code, log = run(["vvp", "-n", out_file], workdir, SIM_SECONDS)
    upper = log.upper()
    passed = code == 0 and "PASS" in upper and "FAIL" not in upper and "ERROR" not in upper
    return passed, log


def main():
    parser = argparse.ArgumentParser(description="OpenCode writes RTL, Icarus Verilog checks it.")
    parser.add_argument("spec", help="text or markdown file describing the module")
    parser.add_argument("--top", required=True, help="module name; files are rtl/<top>.v and tb/<top>_tb.v")
    parser.add_argument("--workdir", default=".", help="project folder OpenCode works in (default: current folder)")
    parser.add_argument("--tb", help="your own testbench (module <top>_tb printing PASS/FAIL); skips writing one")
    parser.add_argument("--model", help="OpenCode model as provider/model, e.g. lmstudio/gpt-oss-120b")
    parser.add_argument("--tries", type=int, default=3, help="simulation attempts, including fixes (default 3)")
    parser.add_argument("--seconds", type=int, default=600, help="time limit for each OpenCode call (default 600)")
    parser.add_argument("--opencode", default="opencode", help="opencode command (default: opencode)")
    parser.add_argument("--ask", action="store_true", help="do not pass --auto; OpenCode asks before writing")
    parser.add_argument("--verbose", action="store_true", help="print OpenCode output")
    args = parser.parse_args()

    workdir = os.path.abspath(args.workdir)
    for tool in ("iverilog", "vvp"):
        if not shutil.which(tool):
            sys.exit(f"{tool} not found. Install Icarus Verilog (Ubuntu: sudo apt install iverilog).")
    with open(args.spec, encoding="utf-8") as handle:
        spec = handle.read().strip()

    rtl = f"rtl/{args.top}.v"
    tb = os.path.abspath(args.tb) if args.tb else os.path.join(workdir, "tb", f"{args.top}_tb.v")
    for folder in ("rtl", "tb"):
        os.makedirs(os.path.join(workdir, folder), exist_ok=True)

    opencode(args, workdir,
             f"Write synthesizable Verilog for module `{args.top}` in the file {rtl}, following this specification. "
             f"Write only that file; do not write a testbench or run anything.\n\nSpecification:\n{spec}")
    if not os.path.exists(os.path.join(workdir, rtl)):
        sys.exit(f"OpenCode did not create {rtl}.")

    if not args.tb:
        # A separate session, so the testbench is not written by the same conversation as the RTL.
        opencode(args, workdir,
                 f"Write a self-checking Verilog testbench module `{args.top}_tb` in the file tb/{args.top}_tb.v for module "
                 f"`{args.top}` described below. Check the outputs against the specification, not against {rtl}. "
                 "Print exactly PASS when every check passes, print FAIL with details on any mismatch, then call $finish. "
                 f"Write only that file.\n\nSpecification:\n{spec}")
        if not os.path.exists(tb):
            sys.exit(f"OpenCode did not create tb/{args.top}_tb.v.")

    for attempt in range(1, args.tries + 1):
        passed, log = simulate(workdir, args.top, tb)
        print(f"\n=== simulation attempt {attempt}: {'PASS' if passed else 'FAIL'} ===\n{log[-3000:]}")
        if passed:
            print(f"\nDone: {rtl} passes {os.path.relpath(tb, workdir)}.")
            return 0
        if attempt == args.tries:
            break
        opencode(args, workdir,
                 f"The simulation of {rtl} failed. Fix {rtl} only; do not change the testbench.\n\n"
                 f"Specification:\n{spec}\n\nSimulation output:\n{log[-6000:]}")
    print(f"\nStill failing after {args.tries} attempt{'' if args.tries == 1 else 's'}. Check {rtl} and the output above.")
    return 1


if __name__ == "__main__":
    sys.exit(main())
