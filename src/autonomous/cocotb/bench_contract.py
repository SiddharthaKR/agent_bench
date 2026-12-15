"""Verdict helpers for a model-written cocotb public bench (Agent Bench A3.1).

The bench imports this module and reports through it, so the same CHECK/TB_DONE contract that governs SystemVerilog
benches decides cocotb benches. It never prints anything else: the harness reads only these lines.

    from bench_contract import check, start_clock
    start_clock(dut.clk)                    # 10 ns clock; every rising edge counts as one simulated cycle
    check("reset priority", dut.q.value == 0, "q after reset")   # one evaluation of one requirement
"""
import os
import sys
import cocotb
from cocotb.clock import Clock
from cocotb.triggers import RisingEdge
from cocotb.utils import get_sim_time

_evals = {}
_fails = {}
_first = {}
_state = {"cycles": 0}
_DETAIL_LIMIT = 5


def _emit(line):
    sys.stdout.write(line + "\n")
    sys.stdout.flush()


def check(req, cond, msg=""):
    """Record one evaluation of requirement `req`. A failure is counted, reported and then raises AssertionError so the test fails in results.xml."""
    req = str(req)
    ok = bool(cond)
    _evals[req] = _evals.get(req, 0) + 1
    if not ok:
        _fails[req] = _fails.get(req, 0) + 1
        t = get_sim_time("ns")
        detail = "t=%sns %s" % (int(t), str(msg)[:160])
        _first.setdefault(req, detail)
        if _fails[req] <= _DETAIL_LIMIT:
            _emit("DETAIL %s %s" % (req, detail))
        # A failed evaluation also fails the cocotb test, so results.xml shows it to any external runner.
        raise AssertionError("%s: %s" % (req, detail))
    return ok


def param(name, default):
    """Value of a top-level parameter the harness set for this run (an int), or `default`."""
    v = os.environ.get("BENCH_PARAM_" + str(name))
    return int(v) if v is not None else default


def start_clock(sig, period_ns=10):
    """Start a clock on `sig` and count its rising edges as simulated cycles. Call once per test."""
    cocotb.start_soon(Clock(sig, period_ns, units="ns").start())

    async def _count():
        while True:
            await RisingEdge(sig)
            _state["cycles"] += 1

    cocotb.start_soon(_count())


def report():
    total = 0
    failed = 0
    for req in _evals:
        n = _evals[req]
        total += n
        f = _fails.get(req, 0)
        failed += f
        if f:
            _emit("CHECK %s FAIL evals=%d %d of %d failed; first %s" % (req, n, f, n, _first[req]))
        else:
            _emit("CHECK %s PASS evals=%d" % (req, n))
    _emit("TB_DONE checks=%d fails=%d cycles=%d" % (total, failed, _state["cycles"]))
