import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collectProjectFacts, summarizeProjectFacts } from "../src/fpga/project-facts.ts";

const fixtures = path.resolve(import.meta.dirname, "fixtures", "projects");
const dirs: string[] = [];
async function tmp(): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), "project-facts-"));
	dirs.push(dir);
	return dir;
}
afterEach(async () => {
	while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

describe("project facts: XPR project", () => {
	it("reads part, top, filesets with project-relative paths, IP and block designs from the .xpr", async () => {
		const facts = await collectProjectFacts(path.join(fixtures, "xpr-demo"));
		expect(facts.kind).toBe("xpr");
		expect(facts.xpr).toBe("demo.xpr");
		expect(facts.part).toBe("xc7a35tcpg236-1");
		expect(facts.top).toEqual({ name: "top", source: "xpr" });
		const names = facts.filesets.map((f) => `${f.name}:${f.type}`);
		expect(names).toEqual(["sources_1:DesignSrcs", "constrs_1:Constrs", "sim_1:SimulationSrcs"]);
		const sources = facts.filesets[0]!;
		expect(sources.files.map((f) => f.path)).toEqual(["rtl/top.v", "rtl/blinker.v", "ip/clk_wiz_0/clk_wiz_0.xci", "bd/design_1/design_1.bd"]);
		expect(sources.files[0]!.usedIn).toEqual(["synthesis", "implementation", "simulation"]);
		expect(sources.files.every((f) => f.exists)).toBe(true);
		expect(facts.filesets[2]!.top).toBe("tb_top");
		expect(facts.ips).toEqual([{ name: "clk_wiz_0", file: "ip/clk_wiz_0/clk_wiz_0.xci", vlnv: "xilinx.com:ip:clk_wiz:6.0" }]);
		expect(facts.blockDesigns).toEqual(["design_1"]);
	});

	it("parses XDC clocks, generated clocks, pins and I/O standards with file and line", async () => {
		const facts = await collectProjectFacts(path.join(fixtures, "xpr-demo"));
		expect(facts.clocks).toEqual([{ name: "sys_clk", periodNs: 10, ports: ["clk_in"], file: "constraints/top.xdc", line: 2 }]);
		expect(facts.generatedClocks).toHaveLength(1);
		expect(facts.generatedClocks[0]).toMatchObject({ name: "clk_div", source: "clk_in", divideBy: 2, file: "constraints/top.xdc", line: 3 });
		const byPort = Object.fromEntries(facts.pins.map((p) => [p.port, p]));
		expect(byPort.clk_in).toMatchObject({ pin: "W5", ioStandard: "LVCMOS33", line: 5 });
		expect(byPort.rst_n).toMatchObject({ pin: "U18", ioStandard: "LVCMOS33" });
		expect(byPort.led).toMatchObject({ pin: "U16", ioStandard: "LVCMOS33" });
	});

	it("finds resets by port name and by driver, with polarity", async () => {
		const facts = await collectProjectFacts(path.join(fixtures, "xpr-demo"));
		const resets = facts.resets.map((r) => `${r.module}.${r.name}:${r.via}:${r.activeLow ? "low" : "high"}`);
		expect(resets).toContain("top.rst_n:port-name:low");
		expect(resets).toContain("blinker.rst:port-name:high");
		expect(resets).toContain("top.sync_rst:driver:high");
		const driven = facts.resets.find((r) => r.name === "sync_rst")!;
		expect(driven.detail).toMatch(/register/);
	});

	it("builds the hierarchy from instantiations, treating IP as leaf cells, and never guesses a top silently", async () => {
		const facts = await collectProjectFacts(path.join(fixtures, "xpr-demo"));
		const top = facts.modules.find((m) => m.name === "top")!;
		expect(top.file).toBe("rtl/top.v");
		expect(top.ports).toEqual(["clk_in", "rst_n", "led"]);
		expect(top.instances).toEqual([
			{ module: "clk_wiz_0", name: "u_clk", ip: true },
			{ module: "blinker", name: "u_blink", ip: false, params: { DIV: "24" } },
		]);
		expect(facts.modules.find((m) => m.name === "tb_top")!.instances[0]).toMatchObject({ module: "top", name: "dut" });
		expect(facts.unknowns.some((u) => /IP status/.test(u))).toBe(true);
		expect(facts.unknowns.some((u) => /block design.*not parsed/i.test(u))).toBe(true);
		expect(facts.unknowns.some((u) => /compile order/i.test(u))).toBe(true);
	});

	it("flags source files the project lists but the disk does not have", async () => {
		const facts = await collectProjectFacts(path.join(fixtures, "vivado-fail"));
		expect(facts.filesets[0]!.files.find((f) => f.path === "rtl/missing.v")!.exists).toBe(false);
		expect(facts.unknowns.some((u) => u.includes("rtl/missing.v") && /missing/i.test(u))).toBe(true);
		expect(facts.top).toEqual({ name: "main", source: "xpr" });
	});
});

describe("project facts: nested GUI-created project (REL3-A2)", () => {
	it("finds a non-default XPR three folders below the open folder and lists every XPR it saw", async () => {
		const root = await tmp();
		await cp(path.join(fixtures, "fifo-nested"), root, { recursive: true });
		const facts = await collectProjectFacts(root);
		expect(facts.kind).toBe("xpr");
		expect(facts.xpr).toBe("hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr");
		expect(facts.xprCandidates).toEqual(["hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr"]);
		expect(facts.top?.name).toBe("stream_top");
		expect(facts.filesets.find((s) => s.type === "SimulationSrcs")?.top).toBe("tb_stream_top");

		await mkdir(path.join(root, "alt", "other"), { recursive: true });
		await writeFile(path.join(root, "alt", "other", "other.xpr"), "<Project/>");
		const two = await collectProjectFacts(root);
		expect(two.xprCandidates).toEqual(["alt/other/other.xpr", "hw/vivado/fifo_demo_prj/fifo_demo_prj.xpr"]);
	});
});

// REL3-G4: Vivado records the active design source set only as the SrcSet of the current synthesis run.
describe("project facts: non-default active source set written by Vivado 2025.2", () => {
	it("uses the current synthesis run's source set, not the first one listed", async () => {
		const root = await tmp();
		await cp(path.join(fixtures, "fifo-active-srcset"), root, { recursive: true });
		const facts = await collectProjectFacts(root);
		expect(facts.designSet).toBe("rtl_main");
		expect(facts.top?.name).toBe("stream_top");
		expect(facts.modules.map((m) => m.name).sort()).toEqual(["stream_top", "sync_fifo", "tb_stream_top"]);
		expect(facts.unknowns.join("\n")).not.toMatch(/active one is not recorded/);
	});
});

describe("project facts: RTL-only folder", () => {
	it("infers the top as the uninstantiated module and still finds resets", async () => {
		const facts = await collectProjectFacts(path.join(fixtures, "rtl-only"));
		expect(facts.kind).toBe("rtl-folder");
		expect(facts.xpr).toBeUndefined();
		expect(facts.top).toEqual({ name: "top_rtl", source: "inferred" });
		expect(facts.modules.find((m) => m.name === "top_rtl")!.instances.map((i) => i.name)).toEqual(["c0", "c1"]);
		const resets = facts.resets.map((r) => `${r.module}.${r.name}:${r.via}`);
		expect(resets).toEqual(expect.arrayContaining(["top_rtl.rst_n:port-name", "top_rtl.reset:driver", "counter.reset:port-name"]));
		expect(facts.clocks).toEqual([]);
		expect(facts.unknowns.some((u) => /no constraints/i.test(u))).toBe(true);
	});

	it("reports an ambiguous top instead of picking one", async () => {
		const dir = await tmp();
		await writeFile(path.join(dir, "a.v"), "module a(input clk); endmodule\n");
		await writeFile(path.join(dir, "b.v"), "module b(input clk); endmodule\n");
		const facts = await collectProjectFacts(dir);
		expect(facts.top).toBeUndefined();
		expect(facts.topCandidates).toEqual(["a", "b"]);
		expect(facts.unknowns.some((u) => /ambiguous top/i.test(u) && u.includes("a") && u.includes("b"))).toBe(true);
	});

	it("excludes testbenches from top inference and parses VHDL entities", async () => {
		const dir = await tmp();
		await writeFile(path.join(dir, "core.vhd"), "entity core is\n  port (clk : in std_logic; rstn : in std_logic);\nend entity;\narchitecture rtl of core is begin end;\n");
		await writeFile(path.join(dir, "wrap.vhd"), "entity wrap is port (clk : in std_logic); end entity;\narchitecture rtl of wrap is begin\n  u0 : entity work.core port map (clk => clk, rstn => '1');\nend;\n");
		await writeFile(path.join(dir, "tb_wrap.v"), "module tb_wrap; endmodule\n");
		const facts = await collectProjectFacts(dir);
		expect(facts.top).toEqual({ name: "wrap", source: "inferred" });
		expect(facts.modules.find((m) => m.name === "wrap")!.instances).toEqual([{ module: "core", name: "u0", ip: false }]);
		expect(facts.resets.map((r) => r.name)).toContain("rstn");
	});

	it("handles an empty folder with an explicit unknown", async () => {
		const facts = await collectProjectFacts(await tmp());
		expect(facts.kind).toBe("empty");
		expect(facts.unknowns.length).toBeGreaterThan(0);
	});
});

describe("project facts: real Vivado 2025.2 project (sanitized)", () => {
	it("reads the real .xpr layout: sources outside the project dir, JSON .xci, utils set", async () => {
		const facts = await collectProjectFacts(path.join(fixtures, "xpr-real"));
		expect(facts.part).toBe("xcku5p-ffvb676-2-e");
		expect(facts.top).toEqual({ name: "top", source: "xpr" });
		expect(facts.filesets[0]!.files.map((f) => f.path)).toEqual(["demo.srcs/sources_1/ip/clk_wiz_0/clk_wiz_0.xci", "../rtl/blinker.v", "../rtl/top.v"]);
		expect(facts.filesets.every((f) => f.files.every((x) => x.exists))).toBe(true);
		expect(facts.ips).toEqual([{ name: "clk_wiz_0", file: "demo.srcs/sources_1/ip/clk_wiz_0/clk_wiz_0.xci", vlnv: "xilinx.com:ip:clk_wiz:6.0" }]);
		expect(facts.clocks[0]).toMatchObject({ name: "sys_clk", periodNs: 10, ports: ["clk_in"] });
		expect(facts.modules.find((m) => m.name === "top")!.instances.map((i) => i.module)).toEqual(["clk_wiz_0", "blinker"]);
	});
});
describe("project facts: hashing and isolation", () => {
	async function copyDemo(): Promise<string> {
		const dir = await tmp();
		await cp(path.join(fixtures, "xpr-demo"), dir, { recursive: true });
		return dir;
	}

	it("hash follows project inputs, not unrelated files", async () => {
		const dir = await copyDemo();
		const a = await collectProjectFacts(dir);
		await writeFile(path.join(dir, "README.md"), "unrelated\n");
		expect((await collectProjectFacts(dir)).hash).toBe(a.hash);
		await writeFile(path.join(dir, "constraints", "top.xdc"), "create_clock -period 8.000 -name sys_clk [get_ports clk_in]\n");
		const b = await collectProjectFacts(dir);
		expect(b.hash).not.toBe(a.hash);
		expect(b.clocks[0]!.periodNs).toBe(8);
	});

	it("never writes into the project folder", async () => {
		const dir = await copyDemo();
		const listing = async (): Promise<string> => (await (await import("node:fs/promises")).readdir(dir, { recursive: true })).sort().join("|");
		const before = await listing();
		const cacheDir = await tmp();
		await collectProjectFacts(dir, { cacheDir });
		expect(await listing()).toBe(before);
	});

	it("caches by hash: a second call reads the cache, and an input change invalidates it", async () => {
		const dir = await copyDemo();
		const cacheDir = await tmp();
		const first = await collectProjectFacts(dir, { cacheDir });
		expect(first.cached).toBe(false);
		expect((await collectProjectFacts(dir, { cacheDir })).cached).toBe(true);
		await writeFile(path.join(dir, "rtl", "blinker.v"), (await readFile(path.join(dir, "rtl", "blinker.v"), "utf8")) + "\n// edit\n");
		expect((await collectProjectFacts(dir, { cacheDir })).cached).toBe(false);
	});
});

describe("project facts: summary", () => {
	it("is short, names provenance and lists unknowns", async () => {
		const text = summarizeProjectFacts(await collectProjectFacts(path.join(fixtures, "xpr-demo")));
		expect(text.split("\n").length).toBeLessThanOrEqual(24);
		expect(text).toContain("xc7a35tcpg236-1");
		expect(text).toContain("top: top (from demo.xpr)");
		expect(text).toContain("sys_clk 10 ns on clk_in");
		expect(text).toContain("Unknown:");
	});

	it("says the top is ambiguous rather than naming one", async () => {
		const dir = await tmp();
		await mkdir(dir, { recursive: true });
		await writeFile(path.join(dir, "a.v"), "module a(input clk); endmodule\n");
		await writeFile(path.join(dir, "b.v"), "module b(input clk); endmodule\n");
		expect(summarizeProjectFacts(await collectProjectFacts(dir))).toMatch(/top: ambiguous \(a, b\)/);
	});
});

describe("project facts: a project added later (IL4)", () => {
	it("lists a second .xpr added after the first call, although the chosen project is unchanged", async () => {
		const dir = await mkdtemp(path.join(os.tmpdir(), "facts-added-"));
		try {
			const xpr = (name: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<Project Product="Vivado" Version="7" Minor="71" Path="${name}"><Configuration><Option Name="Part" Val="xc7a35tcpg236-1"/></Configuration></Project>\n`;
			await mkdir(path.join(dir, "a"));
			await writeFile(path.join(dir, "a", "one.xpr"), xpr("one"));
			expect((await collectProjectFacts(dir)).xprCandidates).toEqual(["a/one.xpr"]);
			await mkdir(path.join(dir, "b"));
			await writeFile(path.join(dir, "b", "two.xpr"), xpr("two"));
			expect((await collectProjectFacts(dir)).xprCandidates).toEqual(["a/one.xpr", "b/two.xpr"]);
		} finally { await rm(dir, { recursive: true, force: true }); }
	});
});
