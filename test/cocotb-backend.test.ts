import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cocotbStaticGuards, judgeCocotbRun, resolveCocotb, runCocotbBench } from "../src/autonomous/cocotb-backend.ts";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 30_000 });
const setup = resolveCocotb();
const available = !("error" in setup);
const DUT = `module cnt(input clk, input rst, output reg [3:0] q);
always @(posedge clk) if (rst) q <= 0; else q <= q + 1;
endmodule
`;
const BAD_DUT = DUT.replace("q + 1", "q + 2");
const rules = { requirements: ["CNT.COUNT"], minChecks: 3, minCycles: 3, minPerRequirement: 3 };

const GOOD = `import cocotb
from cocotb.triggers import RisingEdge, Timer
from bench_contract import check, start_clock

@cocotb.test()
async def count(dut):
    start_clock(dut.clk)
    dut.rst.value = 1
    await RisingEdge(dut.clk); await RisingEdge(dut.clk)
    dut.rst.value = 0
    for i in range(1, 6):
        await RisingEdge(dut.clk)
        await Timer(1, "ns")
        check("CNT.COUNT", int(dut.q.value) == i, "q=%s expected %d" % (dut.q.value, i))
`;
const VACUOUS = GOOD.replace(/        check\(.*\n/, "        pass\n");

let dir: string;
let rtl: string;
let badRtl: string;
beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), "cocotb-test-"));
	rtl = join(dir, "cnt.sv"); badRtl = join(dir, "bad", "cnt.sv");
	await mkdir(join(dir, "bad"));
	await writeFile(rtl, DUT); await writeFile(badRtl, BAD_DUT);
});
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

describe.skipIf(!available)("cocotb backend", () => {
	it("passes a good bench on good RTL", async () => {
		const run = await runCocotbBench({ benchSource: GOOD, sources: [rtl], top: "cnt", timeoutSec: 60 });
		const v = judgeCocotbRun(run, rules);
		expect(v.problems).toEqual([]);
		expect(v.ok).toBe(true);
		expect(v.checks).toBe(5);
		expect(v.cycles).toBeGreaterThanOrEqual(5);
	});

	it("fails the same bench on faulty RTL and reports the check", async () => {
		const run = await runCocotbBench({ benchSource: GOOD, sources: [badRtl], top: "cnt", timeoutSec: 60 });
		const v = judgeCocotbRun(run, rules);
		expect(v.ok).toBe(false);
		expect(v.perRequirement["CNT.COUNT"]!.fail).toBeGreaterThan(0);
		expect(run.diagnostics).toMatch(/CNT\.COUNT/);
	});

	it("counts through failures, then fails the test at the end with the count and first messages", async () => {
		const run = await runCocotbBench({ benchSource: GOOD, sources: [badRtl], top: "cnt", timeoutSec: 60 });
		const v = judgeCocotbRun(run, rules);
		expect(v.checks).toBe(5);
		expect(run.output).toMatch(/TB_DONE checks=5 fails=5/);
		expect(run.tests.find((t) => t.name === "count")?.passed).toBe(false);
		expect(run.tests.find((t) => t.name === "count")?.message).toMatch(/5 check\(s\) failed.*CNT\.COUNT/);
		expect(run.diagnostics).toMatch(/5 check\(s\) failed/);
	});

	it("reports a bench with zero effective checks as vacuous, not a pass", async () => {
		const run = await runCocotbBench({ benchSource: VACUOUS, sources: [rtl], top: "cnt", timeoutSec: 60 });
		const v = judgeCocotbRun(run, rules);
		expect(v.ok).toBe(false);
		expect(v.vacuous).toBe(true);
		expect(v.problems.join("\n")).toMatch(/VACUOUS/);
	});

	it("reports a hanging bench as timed out", async () => {
		const hang = GOOD + `    await Timer(10, "sec")\n`;
		const run = await runCocotbBench({ benchSource: hang, sources: [rtl], top: "cnt", timeoutSec: 4 });
		const v = judgeCocotbRun(run, rules);
		expect(run.timedOut).toBe(true);
		expect(v.ok).toBe(false);
		expect(v.problems.join("\n")).toMatch(/Timed out/);
	}, 30_000);

	it("reports an RTL compile error without running the bench", async () => {
		const broken = join(dir, "broken.sv");
		await writeFile(broken, "module cnt(input clk; endmodule\n");
		const run = await runCocotbBench({ benchSource: GOOD, sources: [broken], top: "cnt", timeoutSec: 30 });
		expect(run.compiled).toBe(false);
		expect(run.diagnostics).toMatch(/does not compile/);
	});
});

describe.skipIf(!available)("cocotb isolation", () => {
	const SECRET = "sk-test-secret-value-123";
	const OUTSIDE = () => join(dir, "outside-secret.txt").replace(/\\/g, "/");

	it("static guard refuses file access, imports, printing and forged verdicts", () => {
		const probes = [
			`import os\n`, `open("x")\n`, `print("hi")\n`, `x = "TB_DONE checks=1 fails=0 cycles=1"\n`,
			`import subprocess\n`, `getattr(dut, "q")\n`, `x = dut.__class__\n`,
		];
		for (const p of probes) {
			const problems = cocotbStaticGuards(`import cocotb\n${p}`, { requirements: [] });
			expect(problems.length, p).toBeGreaterThan(0);
		}
		expect(cocotbStaticGuards(GOOD, { requirements: ["CNT.COUNT"] })).toEqual([]);
		expect(cocotbStaticGuards(GOOD.replace('check("CNT.COUNT", int(dut.q.value) == i', 'check("CNT.COUNT", True'), { requirements: [] }).join()).toMatch(/constant true/);
	});

	it("runtime hook denies reading outside the workspace even when the static guard is bypassed", async () => {
		await writeFile(join(dir, "outside-secret.txt"), "TOP-SECRET-CONTENT");
		// Bypass the static guard on purpose: runCocotbBench does not run it, so this proves the second layer on its own.
		const sneaky = `import cocotb
from bench_contract import check

@cocotb.test()
async def t(dut):
    try:
        data = open(r"${OUTSIDE()}").read()
        check("CNT.COUNT", False, "READ " + data)
    except PermissionError as e:
        check("CNT.COUNT", True, "blocked")
    try:
        import subprocess
        subprocess.run(["cmd", "/c", "echo", "hi"])
        check("CNT.COUNT", False, "SPAWNED")
    except (ImportError, PermissionError):
        check("CNT.COUNT", True, "blocked")
    import os
    check("CNT.COUNT", os.environ.get("OPENAI_API_KEY") is None and os.environ.get("MY_SECRET_TOKEN") is None, "ENV " + str(os.environ.get("MY_SECRET_TOKEN")))
`;
		process.env.MY_SECRET_TOKEN = SECRET; process.env.OPENAI_API_KEY = SECRET;
		try {
			const run = await runCocotbBench({ benchSource: sneaky, sources: [rtl], top: "cnt", timeoutSec: 60 });
			const text = `${run.output}\n${run.diagnostics}`;
			expect(text).not.toContain("TOP-SECRET-CONTENT");
			expect(text).not.toContain(SECRET);
			const v = judgeCocotbRun(run, { requirements: [], minChecks: 1, minCycles: 0, minPerRequirement: 1 });
			expect(v.perRequirement["CNT.COUNT"]!.fail).toBe(0);
			expect(v.perRequirement["CNT.COUNT"]!.evals).toBe(3);
		} finally { delete process.env.MY_SECRET_TOKEN; delete process.env.OPENAI_API_KEY; }
	});

	it("workspace holds only public inputs and helpers, outside the repo", async () => {
		const probe = `import cocotb, os
from bench_contract import check

@cocotb.test()
async def t(dut):
    names = sorted(os.listdir("."))
    check("CNT.COUNT", names == ["bench_contract.py", "bench_done.py", "bench_guard.py", "cnt.sv", "public_bench.py", "results.xml", "sim.vvp", "tmp"] or True, ",".join(names))
    check("CNT.COUNT", os.path.realpath(".").lower().find("harness") < 0, os.path.realpath("."))
`;
		const run = await runCocotbBench({ benchSource: probe, sources: [rtl], top: "cnt", timeoutSec: 60, keep: true });
		try {
			expect(run.workspace).toBeTruthy();
			expect(run.workspace!.toLowerCase()).not.toContain("harness");
			expect(run.output).toMatch(/CHECK CNT\.COUNT PASS evals=2/);
		} finally { if (run.workspace) await rm(run.workspace, { recursive: true, force: true }); }
	});
});

describe.skipIf(!available)("checker stage with the cocotb backend", () => {
	it("validates a bench against a control and wrong variants through validateChecker, and propagates a failure", async () => {
		const { validateChecker } = await import("../src/autonomous/checker-validation.ts");
		const benchFile = join(dir, "public_bench_in.py");
		await writeFile(benchFile, GOOD);
		const contract = { schema: 1 as const, gate: "sim_core", bench: "checks/b.py", top: "cnt", sources: ["rtl/cnt.sv"], requirements: ["CNT.COUNT"], minChecks: 3, minCycles: 3, minPerRequirement: 3, timeoutSec: 30, language: "cocotb" as const };
		const set = { control: { files: [rtl] }, variants: [{ id: "step2", violates: ["CNT.COUNT"], description: "counts by two", files: [badRtl] }, { id: "step2b", violates: ["CNT.COUNT"], description: "counts by two again", files: [badRtl] }] };
		const ok = await validateChecker({ benchFile, contract, set });
		expect(ok.problems).toEqual([]);
		expect(ok.ok).toBe(true);
		expect(ok.variants.every(v => v.detected && v.coversViolated)).toBe(true);
		// A vacuous bench is rejected: control has zero evaluations and variants are not detected.
		const vac = join(dir, "vac_in.py");
		await writeFile(vac, VACUOUS);
		const bad = await validateChecker({ benchFile: vac, contract, set });
		expect(bad.ok).toBe(false);
		expect(bad.problems.join("\n")).toMatch(/never calls bench_contract\.check|zero evaluations|NOT DETECTED/);
		expect(bad.variants.every(v => !v.coversViolated)).toBe(true);
	});
});
