import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadAgent } from "../src/agent.ts";
import { realExec } from "../src/tools/index.ts";
import { findVivado, generateVivadoBuildTcl, vivadoBuild } from "../src/tools/vivado_build.ts";
import { findVivadoRoot } from "../src/tools/ip/discovery.ts";
import { vivadoReport } from "../src/tools/vivado_report.ts";
import type { ToolContext } from "../src/types.ts";

const tempDirs: string[] = [];
const saved = { viv: process.env.AGENT_BENCH_VIVADO, fac: process.env.FACTORY_VIVADO, path: process.env.PATH, scenario: process.env.FAKE_SCENARIO };
async function tmp(prefix: string): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}
const ctx = (workspace: string): ToolContext => ({ workspace, exec: realExec, commands: { compile: [], simulate: [] } });

const FAKE = `import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const a = process.argv.slice(2);
const tclargs = a.slice(a.indexOf("-tclargs") + 1);
const tcl = readFileSync(a[a.indexOf("-source") + 1], "utf8");
const [outdir, bit] = tclargs;
let scenario = process.env.FAKE_SCENARIO || "pass";
const firstSource = tclargs[3] ? readFileSync(tclargs[3], "utf8") : "";
const marked = /FAKE:(\\S+)/.exec(firstSource);
if (marked) scenario = marked[1];
const slow = scenario.startsWith("slow-");
if (slow) scenario = scenario.slice(5);
console.log("FAKEARGS " + JSON.stringify(tclargs));
if (scenario === "crash") process.exit(3);
if (scenario === "snapshot") {
  let root = outdir;
  while (path.basename(root) !== "vivado_build") root = path.dirname(root);
  copyFileSync(path.join(outdir, "build.json"), path.join(root, "snapshot.json"));
}
console.log("AB_STAGE read begin");
console.log("AB_STAGE read ok");
if (slow) {
  console.log("AB_STAGE synth begin");
  await new Promise((r) => setTimeout(r, Number(process.env.FAKE_SLEEP_MS || 800)));
}
if (scenario === "synth-error") {
  console.log("AB_STAGE synth failed");
  console.log("AB_ERROR synth: [Synth 8-439] module 'nope' not found");
  console.log("AB_FLOW failed");
  process.exit(1);
}
writeFileSync(path.join(outdir, "post_synth_utilization.rpt"), "| CLB LUTs | 120 | 0 | 0 | 216960 | 0.06 |\\n| CLB Registers | 80 | 0 | 0 | 433920 | 0.02 |\\n");
if (tcl.includes("route_design")) {
  writeFileSync(path.join(outdir, "utilization.rpt"), "| CLB LUTs | 121 | 0 | 0 | 216960 | 0.06 |\\n| CLB Registers | 80 | 0 | 0 | 433920 | 0.02 |\\n| DSPs | 2 | 0 | 0 | 1824 | 0.11 |\\n");
  if (scenario === "timing-fail") {
    console.log("AB_RESULT wns=-0.5 whs=0.01");
    console.log("AB_RESULT unrouted=0");
    console.log("AB_STAGE gate failed");
    console.log("AB_ERROR gate: timing gate: wns=-0.5 whs=0.01 unrouted=0; bitstream not written");
    console.log("AB_FLOW failed");
    process.exit(1);
  }
  console.log("AB_RESULT wns=1.2 whs=0.03");
  console.log("AB_RESULT unrouted=0");
}
if (tcl.includes("write_bitstream") && scenario !== "no-bit") writeFileSync(bit, scenario === "empty-bit" ? "" : "BIT");
console.log("AB_STAGE done ok");
console.log("AB_FLOW ok");
`;

async function setupFake(): Promise<string> {
	const dir = await tmp("viv-fake-");
	await writeFile(path.join(dir, "fake.mjs"), FAKE);
	if (process.platform === "win32") {
		const bat = path.join(dir, "vivado.cmd");
		await writeFile(bat, `@echo off\r\nnode "%~dp0fake.mjs" %*\r\n`);
		return bat;
	}
	const sh = path.join(dir, "vivado");
	await writeFile(sh, `#!/bin/sh\nexec node "$(dirname "$0")/fake.mjs" "$@"\n`);
	await chmod(sh, 0o755);
	return sh;
}

async function project(): Promise<string> {
	const ws = await tmp("viv-ws-");
	await mkdir(path.join(ws, "rtl"));
	await writeFile(path.join(ws, "rtl", "top.sv"), "module top; endmodule\n");
	await writeFile(path.join(ws, "rtl", "sub.v"), "module sub; endmodule\n");
	await writeFile(path.join(ws, "rtl", "defs.vh"), "`define X 1\n");
	await writeFile(path.join(ws, "notes.txt"), "x");
	await writeFile(path.join(ws, "pins.xdc"), "create_clock -period 10 [get_ports clk]\n");
	return ws;
}

beforeEach(() => { delete process.env.FACTORY_VIVADO; delete process.env.FAKE_SCENARIO; });
afterEach(async () => {
	for (const [k, v] of [["AGENT_BENCH_VIVADO", saved.viv], ["FACTORY_VIVADO", saved.fac], ["PATH", saved.path], ["FAKE_SCENARIO", saved.scenario]] as const) {
		if (v === undefined) delete process.env[k]; else process.env[k] = v;
	}
	while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

const base = { top: "top", part: "xcku5p-ffvb676-2-e", sources: "rtl/top.sv" };

describe("vivado_build argument checks", () => {
	it("rejects bad values before looking for Vivado", async () => {
		process.env.AGENT_BENCH_VIVADO = "does-not-matter";
		const ws = await project();
		const run = (a: Record<string, string | number>) => vivadoBuild.run({ ...base, ...a }, ctx(ws));
		expect((await run({ top: "1bad" })).ok).toBe(false);
		expect((await run({ top: "a b" })).text).toContain("valid Verilog module name");
		expect((await run({ part: "intel-5cgx" })).text).toContain("Xilinx part");
		expect((await run({ sources: "../outside.sv" })).text).toContain("outside");
		expect((await run({ sources: "rtl/missing.sv" })).text).toContain("does not exist");
		expect((await run({ sources: "notes.txt" })).text).toContain("not a .v");
		expect((await run({ sources: "rtl/defs.vh" })).text).toContain("only header");
		expect((await run({ stage: "bitstream" })).text).toContain("needs an xdc");
		expect((await run({ stage: "weird" })).text).toContain("stage must be");
		expect((await run({ xdc: "notes.txt" })).text).toContain("not an .xdc");
	});

	// RFSoC board t09/t10: a block-design project was offered to vivado_build 12 times; the refusal said only "not a .v file".
	it("says how a block design, IP or VHDL source is built instead, and not to retry", async () => {
		process.env.AGENT_BENCH_VIVADO = "does-not-matter";
		const ws = await project();
		const run = (a: Record<string, string | number>) => vivadoBuild.run({ ...base, ...a }, ctx(ws));
		for (const source of ["bd/base/base.bd", "ip/fifo/fifo.xci", "rtl/top.vhd"]) {
			const text = (await run({ sources: source })).text;
			expect(text).toContain("not a .v");
			expect(text).toMatch(/-mode batch -source/);
			expect(text).toMatch(/Do not retry vivado_build/);
		}
		expect((await run({ sources: "notes.txt" })).text).not.toMatch(/-mode batch/);
	});
});

describe("vivado_build Tcl", () => {
	it("uses a fixed template", () => {
		const synth = generateVivadoBuildTcl({ top: "top", part: "xcku5p-ffvb676-2-e", stage: "synth", xdc: false });
		expect(synth).toContain("synth_design -top top -part xcku5p-ffvb676-2-e");
		expect(synth).not.toContain("read_xdc");
		expect(synth).not.toContain("write_bitstream");
		expect(synth).not.toContain("route_design");
		const impl = generateVivadoBuildTcl({ top: "top", part: "xc7a35t", stage: "impl", xdc: true });
		expect(impl).toContain("read_xdc");
		expect(impl).toContain("route_design");
		expect(impl).toContain("report_clock_interaction");
		expect(impl).not.toContain("write_bitstream");
		const bit = generateVivadoBuildTcl({ top: "top", part: "xc7a35t", stage: "bitstream", xdc: true });
		expect(bit).toContain("write_bitstream -force $bitfile");
		expect(bit).toContain("timing gate");
		expect(bit).toContain("$wns < 0 || $whs < 0 || $unrouted > 0");
		expect(bit.indexOf("timing gate")).toBeLessThan(bit.indexOf("write_bitstream"));
	});
});

describe("vivado_build with a fake Vivado", () => {
	it("reports Vivado not found", async () => {
		const ws = await project();
		delete process.env.AGENT_BENCH_VIVADO;
		process.env.PATH = await tmp("viv-empty-");
		const r = await vivadoBuild.run(base, ctx(ws));
		expect(r.ok).toBe(false);
		expect(r.text).toContain("Vivado not found; put vivado on PATH or set AGENT_BENCH_VIVADO");
	});

	it("synth passes, expands globs and writes the Tcl under runs/vivado_build", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		const ws = await project();
		const r = await vivadoBuild.run({ ...base, sources: "rtl/*.sv, rtl/sub.v rtl/defs.vh" }, ctx(ws));
		expect(r.text).toContain("OK: vivado_build synth");
		expect(r.ok).toBe(true);
		expect(r.text).toContain("LUT 120");
		const tcl = await readFile(path.join(ws, "runs/vivado_build/top/build.tcl"), "utf8");
		expect(tcl).toContain("synth_design -top top -part xcku5p-ffvb676-2-e");
		expect(r.text).toMatch(/rtl[\\/]+top\.sv/);
		expect(r.text).toMatch(/rtl[\\/]+sub\.v/);
	});

	it("impl without an xdc says timing is unchecked", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		const ws = await project();
		const r = await vivadoBuild.run({ ...base, stage: "impl" }, ctx(ws));
		expect(r.ok).toBe(true);
		expect(r.text).toContain("No clock constraints");
		expect(existsSync(path.join(ws, "runs/vivado_build/top/top.bit"))).toBe(false);
	});

	it("bitstream passes and names the bitstream", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		const ws = await project();
		const r = await vivadoBuild.run({ ...base, stage: "bitstream", xdc: "pins.xdc" }, ctx(ws));
		expect(r.ok).toBe(true);
		expect(r.text).toContain("Bitstream: runs/vivado_build/top/top.bit");
		expect(r.text).toContain("wns=1.2");
		expect(existsSync(path.join(ws, "runs/vivado_build/top/top.bit"))).toBe(true);
		const tcl = await readFile(path.join(ws, "runs/vivado_build/top/build.tcl"), "utf8");
		expect(tcl).toContain("read_xdc");
	});

	it("a timing failure is not ok and writes no bitstream", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		process.env.FAKE_SCENARIO = "timing-fail";
		const ws = await project();
		const r = await vivadoBuild.run({ ...base, stage: "bitstream", xdc: "pins.xdc" }, ctx(ws));
		expect(r.ok).toBe(false);
		expect(r.text).toContain("AB_ERROR gate: timing gate");
		expect(r.text).toContain("No bitstream was written");
	});

	it("a synthesis error shows the AB_ERROR line", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		process.env.FAKE_SCENARIO = "synth-error";
		const ws = await project();
		const r = await vivadoBuild.run(base, ctx(ws));
		expect(r.ok).toBe(false);
		expect(r.text).toContain("AB_ERROR synth: [Synth 8-439]");
	});
});

describe("vivado_build binds reports and artifacts to the attempt that wrote them", () => {
	const bitArgs = { ...base, stage: "bitstream", xdc: "pins.xdc" };
	const dirOf = (ws: string) => path.join(ws, "runs/vivado_build/top");
	const record = async (ws: string) => JSON.parse(await readFile(path.join(dirOf(ws), "build.json"), "utf8")) as Record<string, any>;
	const summary = async (ws: string) => (await vivadoReport.run({ kind: "summary", top: "top" }, ctx(ws))).text;
	const lastGood = "Last successful bitstream: runs/vivado_build/top/last-good/top.bit (attempt 1";

	it("writes build.json with the attempt, outcome and files of each run", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		const ws = await project();
		const r1 = await vivadoBuild.run(bitArgs, ctx(ws));
		expect(r1.text).toContain("Build attempt 1");
		const b1 = await record(ws);
		expect(b1).toMatchObject({ attempt: 1, stage: "bitstream", ok: true, top: "top", part: "xcku5p-ffvb676-2-e", xdc: "pins.xdc" });
		expect(b1.sources).toEqual(["rtl/top.sv"]);
		expect(b1.reports).toContain("utilization.rpt");
		expect(b1.bitstream).toMatchObject({ path: "runs/vivado_build/top/top.bit", bytes: 3 });
		expect(typeof b1.startedAt).toBe("string");
		expect(typeof b1.finishedAt).toBe("string");
		process.env.FAKE_SCENARIO = "timing-fail";
		const r2 = await vivadoBuild.run(bitArgs, ctx(ws));
		expect(r2.text).toContain("Build attempt 2");
		const b2 = await record(ws);
		expect(b2).toMatchObject({ attempt: 2, ok: false, bitstream: null });
		expect(typeof b2.failure).toBe("string");
	});

	it("success then timing-gate failure: old bitstream moves to last-good and the report does not present it as current", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		const ws = await project();
		await vivadoBuild.run(bitArgs, ctx(ws));
		process.env.FAKE_SCENARIO = "timing-fail";
		const r = await vivadoBuild.run(bitArgs, ctx(ws));
		expect(r.ok).toBe(false);
		expect(r.text).toContain(lastGood);
		expect(existsSync(path.join(dirOf(ws), "top.bit"))).toBe(false);
		expect(existsSync(path.join(dirOf(ws), "last-good", "top.bit"))).toBe(true);
		const lg = JSON.parse(await readFile(path.join(dirOf(ws), "last-good", "build.json"), "utf8")) as { attempt: number };
		expect(lg.attempt).toBe(1);
		const s = await summary(ws);
		expect(s.split("\n")[0]).toMatch(/^Reading reports from build attempt 2/);
		expect(s.split("\n")[0]).toContain("FAILED");
		expect(s).not.toContain("Bitstream: runs/vivado_build/top/top.bit");
		expect(s).toContain("Bitstream: not written by attempt 2");
		expect(s).toContain(lastGood);
	});

	it("success then failed synth: stale reports are removed and the failure text does not quote them", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		const ws = await project();
		await vivadoBuild.run(bitArgs, ctx(ws));
		await writeFile(path.join(dirOf(ws), "vivado.log"), "previous Vivado log");
		await writeFile(path.join(dirOf(ws), "vivado.jou"), "previous Vivado journal");
		process.env.FAKE_SCENARIO = "synth-error";
		const r = await vivadoBuild.run(base, ctx(ws));
		expect(r.ok).toBe(false);
		expect(r.text).not.toContain("Utilization:");
		expect(r.text).not.toContain("post_synth_utilization.rpt");
		expect(r.text).not.toContain("vivado.log");
		expect(existsSync(path.join(dirOf(ws), "vivado.jou"))).toBe(false);
		expect(existsSync(path.join(dirOf(ws), "post_synth_utilization.rpt"))).toBe(false);
		expect(existsSync(path.join(dirOf(ws), "utilization.rpt"))).toBe(false);
		expect(existsSync(path.join(dirOf(ws), "top.bit"))).toBe(false);
		expect(r.text).toContain(lastGood);
		const s = await summary(ws);
		expect(s).not.toContain("LUT 121");
		expect(s).not.toContain("Bitstream: runs/vivado_build/top/top.bit");
		expect(s).toContain("Bitstream: not written by attempt 2");
	});

	it("bitstream then synth-only success: no implementation results or bitstream shown as current", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		const ws = await project();
		await vivadoBuild.run(bitArgs, ctx(ws));
		const r = await vivadoBuild.run(base, ctx(ws));
		expect(r.ok).toBe(true);
		expect(r.text).toContain("Build attempt 2");
		expect(r.text).toContain("LUT 120");
		expect(r.text).not.toMatch(/Reports in [^\n]*(^|[ ,])utilization\.rpt/);
		expect(r.text).not.toContain("route_status.rpt");
		const b = await record(ws);
		expect(b.reports).not.toContain("utilization.rpt");
		expect(b.reports).toContain("post_synth_utilization.rpt");
		const s = await summary(ws);
		expect(s.split("\n")[0]).toMatch(/^Reading reports from build attempt 2/);
		expect(s).not.toContain("LUT 121");
		expect(s).not.toContain("Bitstream: runs/vivado_build/top/top.bit");
		expect(s).toContain("Bitstream: not written by attempt 2");
		expect(s).toContain(lastGood);
	});

	it("a successful bitstream command that wrote no file is not ok", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		process.env.FAKE_SCENARIO = "no-bit";
		const ws = await project();
		const r = await vivadoBuild.run(bitArgs, ctx(ws));
		expect(r.ok).toBe(false);
		expect(r.text).toContain("write_bitstream reported success but runs/vivado_build/top/top.bit is missing");
		expect(await record(ws)).toMatchObject({ ok: false, bitstream: null });
	});

	it("a successful bitstream command that wrote an empty file is not ok", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		process.env.FAKE_SCENARIO = "empty-bit";
		const ws = await project();
		const r = await vivadoBuild.run(bitArgs, ctx(ws));
		expect(r.ok).toBe(false);
		expect(r.text).toContain("write_bitstream reported success but runs/vivado_build/top/top.bit is empty");
		expect(r.text).not.toContain("Bitstream: runs/vivado_build/top/top.bit");
		expect((await record(ws)).bitstream).toBeNull();
	});

	it("a bitstream left by an earlier attempt does not count when this attempt writes none", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		const ws = await project();
		await vivadoBuild.run(bitArgs, ctx(ws));
		process.env.FAKE_SCENARIO = "no-bit";
		const r = await vivadoBuild.run(bitArgs, ctx(ws));
		expect(r.ok).toBe(false);
		expect(r.text).toContain("is missing");
		expect(existsSync(path.join(dirOf(ws), "top.bit"))).toBe(false);
		expect((await stat(path.join(dirOf(ws), "last-good", "top.bit"))).size).toBe(3);
	});
});

describe("vivado_build gives every attempt its own directory", () => {
	it("two overlapping builds of one top never share outputs", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		const ws = await project();
		await writeFile(path.join(ws, "rtl", "slow.sv"), "// FAKE:slow-pass\nmodule top; endmodule\n");
		await writeFile(path.join(ws, "rtl", "fast.sv"), "// FAKE:synth-error\nmodule top; endmodule\n");
		const root = path.join(ws, "runs/vivado_build/top");
		const first = vivadoBuild.run({ ...base, sources: "rtl/slow.sv", stage: "impl" }, ctx(ws));
		for (let i = 0; i < 100 && !existsSync(path.join(root, "attempts", "1", "build.json")); i++) await new Promise((r) => setTimeout(r, 50));
		const second = await vivadoBuild.run({ ...base, sources: "rtl/fast.sv" }, ctx(ws));
		const firstResult = await first;
		expect(second.text).toContain("Build attempt 2");
		expect(firstResult.text).toContain("Build attempt 1");
		const a1 = JSON.parse(await readFile(path.join(root, "attempts", "1", "build.json"), "utf8")) as Record<string, any>;
		const a2 = JSON.parse(await readFile(path.join(root, "attempts", "2", "build.json"), "utf8")) as Record<string, any>;
		expect(a1).toMatchObject({ attempt: 1, ok: true, stage: "impl" });
		expect(a2).toMatchObject({ attempt: 2, ok: false });
		expect(existsSync(path.join(root, "attempts", "1", "utilization.rpt"))).toBe(true);
		expect(existsSync(path.join(root, "attempts", "2", "utilization.rpt"))).toBe(false);
		const latest = JSON.parse(await readFile(path.join(root, "build.json"), "utf8")) as Record<string, any>;
		expect(latest).toMatchObject({ attempt: 2, ok: false });
		expect(existsSync(path.join(root, "utilization.rpt"))).toBe(false);
		const s = (await vivadoReport.run({ kind: "summary", top: "top" }, ctx(ws))).text;
		expect(s.split("\n")[0]).toMatch(/^Reading reports from build attempt 2/);
	});
});

describe("vivado_build in-progress and unrecorded states", () => {
	const bitArgs = { ...base, stage: "bitstream", xdc: "pins.xdc" };
	const dirOf = (ws: string) => path.join(ws, "runs/vivado_build/top");
	const summary = async (ws: string) => (await vivadoReport.run({ kind: "summary", top: "top" }, ctx(ws))).text;

	it("build.json is an in-progress record for the new attempt before Vivado starts", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		const ws = await project();
		await vivadoBuild.run(bitArgs, ctx(ws));
		process.env.FAKE_SCENARIO = "snapshot";
		await vivadoBuild.run(bitArgs, ctx(ws));
		const snap = JSON.parse(await readFile(path.join(ws, "runs/vivado_build/snapshot.json"), "utf8")) as Record<string, any>;
		expect(snap).toMatchObject({ attempt: 2, ok: false, lastStage: "running", bitstream: null, reports: [] });
	});

	it("a Vivado crash leaves a record for the new attempt and no stale bitstream claim", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		const ws = await project();
		await vivadoBuild.run(bitArgs, ctx(ws));
		process.env.FAKE_SCENARIO = "crash";
		const r = await vivadoBuild.run(bitArgs, ctx(ws));
		expect(r.ok).toBe(false);
		const b = JSON.parse(await readFile(path.join(dirOf(ws), "build.json"), "utf8")) as Record<string, any>;
		expect(b).toMatchObject({ attempt: 2, ok: false, bitstream: null });
		const s = await summary(ws);
		expect(s).toMatch(/^Reading reports from build attempt 2/);
		expect(s).not.toContain("(attempt 1)");
		expect(s).not.toContain("Bitstream: runs/vivado_build/top/top.bit");
	});

	for (const [label, damage] of [["missing", "missing"], ["corrupt", "corrupt"]] as const) {
		it(`with a ${label} build.json an existing bitstream is copied to last-good before removal`, async () => {
			process.env.AGENT_BENCH_VIVADO = await setupFake();
			const ws = await project();
			await vivadoBuild.run(bitArgs, ctx(ws));
			if (damage === "missing") await rm(path.join(dirOf(ws), "build.json"));
			else await writeFile(path.join(dirOf(ws), "build.json"), "{not json");
			process.env.FAKE_SCENARIO = "timing-fail";
			const r = await vivadoBuild.run(bitArgs, ctx(ws));
			expect(r.ok).toBe(false);
			expect(existsSync(path.join(dirOf(ws), "top.bit"))).toBe(false);
			expect(await readFile(path.join(dirOf(ws), "last-good", "top.bit"), "utf8")).toBe("BIT");
			expect(r.text).toContain("Last successful bitstream: runs/vivado_build/top/last-good/top.bit");
			const s = await summary(ws);
			expect(s).toContain("Last successful bitstream: runs/vivado_build/top/last-good/top.bit");
			expect(s).not.toContain("Bitstream: runs/vivado_build/top/top.bit");
		});
	}

	it("a corrupt build.json does not crash the report", async () => {
		process.env.AGENT_BENCH_VIVADO = await setupFake();
		const ws = await project();
		await vivadoBuild.run(bitArgs, ctx(ws));
		await writeFile(path.join(dirOf(ws), "build.json"), "{not json");
		const r = await vivadoReport.run({ kind: "summary", top: "top" }, ctx(ws));
		expect(r.text.split("\n")[0]).toContain("No build record (build.json)");
	});
});

describe("vivado_build is chat-only for the FPGA agent", () => {
	it("is absent from the workflow path and present with chat", async () => {
		const fpga = path.resolve("agents/fpga");
		const file = JSON.parse(await readFile(path.join(fpga, "agent.json"), "utf8")) as { tools: string[]; chatTools: string[] };
		expect(file.tools).not.toContain("vivado_build");
		expect(file.tools).not.toContain("vivado_report");
		expect(file.chatTools).toContain("vivado_build");
		const workflow = await loadAgent(fpga);
		expect(workflow.specs.map((s) => s.name)).not.toContain("vivado_build");
		expect(workflow.specs.map((s) => s.name)).not.toContain("vivado_report");
		expect(workflow.systemPrompt).not.toContain("vivado_build");
		expect(workflow.systemPrompt).not.toContain("vivado_report");
		const chat = await loadAgent(fpga, { chat: true });
		expect(chat.specs.map((s) => s.name)).toContain("vivado_build");
		expect(chat.systemPrompt).toContain("and the project has no build tools, use vivado_build:");
	});
});

describe("vivado_build source reading", () => {
	it("reads .sv as SystemVerilog, .v as plain Verilog, and headers only as include folders", () => {
		const tcl = generateVivadoBuildTcl({ top: "t", part: "xcku5p-ffvb676-2-e", stage: "synth", xdc: false });
		expect(tcl).toMatch(/\\\.s\?vh\$\}.*lappend incdirs/);
		expect(tcl).toMatch(/\\\.sv\$\}.*read_verilog -sv \$f/);
		expect(tcl).toMatch(/else \{ read_verilog \$f \}/);
	});
});

describe("vivado-batch skill", () => {
	it("teaches read_verilog -sv for SystemVerilog and never the nonexistent read_sv", async () => {
		const skill = await readFile(path.resolve("agents/fpga/skills/vivado-batch.md"), "utf8");
		expect(skill).toContain("read_verilog -sv");
		expect(skill).not.toMatch(/`read_sv`/);
	});
});

describe("GP1d one way to find Vivado", () => {
	const exe = process.platform === "win32" ? "vivado.bat" : "vivado";
	const keep = { xil: process.env.XILINX_VIVADO, search: process.env.AGENT_BENCH_VIVADO_SEARCH };
	afterEach(() => {
		for (const [k, v] of [["XILINX_VIVADO", keep.xil], ["AGENT_BENCH_VIVADO_SEARCH", keep.search]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
	});
	/** A Vivado install as the IP search recognizes it: bin/vivado and data/ip/xilinx, never started. */
	const install = async () => {
		const root = await tmp("viv-install-");
		await mkdir(path.join(root, "bin"), { recursive: true });
		await mkdir(path.join(root, "data", "ip", "xilinx"), { recursive: true });
		await writeFile(path.join(root, "bin", exe), "");
		return root;
	};
	it("with nothing configured and nothing on PATH, finds the Vivado the IP search finds", async () => {
		const root = await install();
		delete process.env.AGENT_BENCH_VIVADO; delete process.env.FACTORY_VIVADO; delete process.env.AGENT_BENCH_VIVADO_SEARCH;
		process.env.PATH = await tmp("viv-empty-");
		process.env.XILINX_VIVADO = root;
		expect(findVivadoRoot()).toBe(root);
		expect(findVivado()).toBe(path.join(root, "bin", exe));
	});
	it("keeps the order: environment variable, configured folder, PATH, then the IP search's folders", async () => {
		const [configured, onPath, searched] = [await install(), await install(), await install()];
		delete process.env.AGENT_BENCH_VIVADO_SEARCH; delete process.env.FACTORY_VIVADO;
		process.env.XILINX_VIVADO = searched;
		process.env.PATH = path.join(onPath, "bin");
		process.env.AGENT_BENCH_VIVADO = "C:/from/env/vivado";
		expect(findVivado(configured)).toBe("C:/from/env/vivado");
		delete process.env.AGENT_BENCH_VIVADO;
		expect(findVivado(configured)).toBe(path.join(configured, "bin", exe));
		expect(findVivado()).toBe(path.join(onPath, "bin", exe));
		process.env.PATH = await tmp("viv-empty-");
		expect(findVivado()).toBe(path.join(searched, "bin", exe));
	});
	it("AGENT_BENCH_VIVADO_SEARCH=off leaves the IP search's folders out, so a test never finds the installed Vivado", async () => {
		delete process.env.AGENT_BENCH_VIVADO; delete process.env.FACTORY_VIVADO;
		process.env.XILINX_VIVADO = await install();
		process.env.PATH = await tmp("viv-empty-");
		process.env.AGENT_BENCH_VIVADO_SEARCH = "off";
		expect(findVivado()).toBeUndefined();
	});
});
