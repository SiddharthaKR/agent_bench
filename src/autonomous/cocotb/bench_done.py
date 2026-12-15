import cocotb
from bench_contract import report


@cocotb.test()
async def zz_bench_done(dut):
    report()
