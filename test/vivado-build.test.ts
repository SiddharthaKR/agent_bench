import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadAgent } from "../src/agent.ts";
import { realExec } from "../src/tools/index.ts";
import { generateVivadoBuildTcl, vivadoBuild } from "../src/tools/vivado_build.ts";
import type { ToolContext } from "../src/types.ts";

const tempDirs: string[] = [];
const saved = { viv: process.env.AGENT_BENCH_VIVADO, fac: process.env.FACTORY_VIVADO, path: process.env.PATH, scenario: process.env.FAKE_SCENARIO };
async function tmp(prefix: string): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}
const ctx = (workspace: string): ToolContext => ({ workspace, exec: realExec, commands: { compile: [], simulate: [] } });

const FAKE = `import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
const a = process.argv.slice(2);
const tclargs = a.slice(a.indexOf("-tclargs") + 1);
const tcl = readFileSync(a[a.indexOf("-source") + 1], "utf8");
const [outdir, bit] = tclargs;
const scenario = process.env.FAKE_SCENARIO || "pass";
console.log("FAKEARGS " + JSON.stringify(tclargs));
console.log("AB_STAGE read begin");
console.log("AB_STAGE read ok");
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
if (tcl.includes("write_bitstream")) writeFileSync(bit, "BIT");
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
		expect(chat.systemPrompt).toContain("use vivado_build to synthesize");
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
