import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CHARS_PER_TOKEN } from "../src/context.ts";
import { buildRepoMap, clearRepoMapCache, createRepoMapTool, MAX_REPO_MAP_TOKENS } from "../src/repo-map.ts";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	clearRepoMapCache();
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		await rm(dir, { recursive: true, force: true });
	}
});

describe("buildRepoMap", () => {
	it("extracts Verilog/SV modules, ports, and instantiated modules", async () => {
		const dir = await makeTempDir("rm-v-");
		await mkdir(path.join(dir, "rtl"), { recursive: true });
		await writeFile(path.join(dir, "rtl/top.sv"), [
			"module top #(parameter W = 8) (",
			"\tinput logic clk,",
			"\tinput logic [W-1:0] din,",
			"\toutput logic [W-1:0] dout",
			");",
			"\tcore u_core (.clk(clk), .d(din), .q(dout));",
			"endmodule",
		].join("\n"));

		const map = await buildRepoMap(dir);
		expect(map.text).toContain("rtl/top.sv");
		expect(map.text).toContain("top(clk, din, dout)");
		expect(map.text).toContain("core");
	});

	it("extracts VHDL entity names and ports", async () => {
		const dir = await makeTempDir("rm-vhd-");
		await writeFile(path.join(dir, "adder.vhd"), [
			"-- 8-bit adder",
			"entity adder is",
			"\tport (",
			"\t\tclk : in std_logic;",
			"\t\ta, b : in std_logic_vector(7 downto 0);",
			"\t\tsum : out std_logic_vector(7 downto 0)",
			"\t);",
			"end entity adder;",
		].join("\n"));

		const map = await buildRepoMap(dir);
		expect(map.text).toContain("adder.vhd");
		expect(map.text).toContain("adder(clk, a, b, sum)");
	});

	it("extracts Tcl first comment line and procs, plus C/C++ and Python", async () => {
		const dir = await makeTempDir("rm-tcl-");
		await writeFile(path.join(dir, "build.tcl"), [
			"# Build the RFSoC board bitstream",
			"proc setup_bd {name} {",
			"\tputs $name",
			"}",
			"proc run_synth {} {",
			"\tlaunch_runs synth_1",
			"}",
		].join("\n"));
		await writeFile(path.join(dir, "conv.cpp"), "int conv2d(int x) {\n\treturn x;\n}\n");
		await writeFile(path.join(dir, "gen.py"), "class Model:\n\tpass\ndef export_weights(path):\n\tpass\n");

		const map = await buildRepoMap(dir);
		expect(map.text).toContain("build.tcl");
		expect(map.text).toContain("Build the RFSoC board bitstream");
		expect(map.text).toContain("setup_bd");
		expect(map.text).toContain("run_synth");
		expect(map.text).toContain("conv.cpp");
		expect(map.text).toContain("conv2d");
		expect(map.text).toContain("gen.py");
		expect(map.text).toContain("Model");
		expect(map.text).toContain("export_weights");
	});

	it("skips Vivado output and build folders", async () => {
		const dir = await makeTempDir("rm-skip-");
		for (const folder of ["node_modules", ".git", "runs", "dist", ".Xil", "proj.cache", "proj.runs", "proj.sim"]) {
			await mkdir(path.join(dir, folder), { recursive: true });
			await writeFile(path.join(dir, folder, "ignored.v"), "module ignored(); endmodule\n");
		}
		await writeFile(path.join(dir, "keep.v"), "module keep(input a); endmodule\n");

		const map = await buildRepoMap(dir);
		expect(map.text).toContain("keep.v");
		expect(map.text).not.toContain("ignored.v");
	});

	it("never exceeds the 1500-token budget and counts remaining files", async () => {
		const dir = await makeTempDir("rm-budget-");
		await mkdir(path.join(dir, "src"), { recursive: true });
		for (let i = 0; i < 200; i++) {
			await writeFile(path.join(dir, `src/module_with_long_name_${String(i).padStart(3, "0")}.sv`), `module mod_${i}(input logic clk, input logic rst, output logic valid); endmodule\n`);
		}

		const map = await buildRepoMap(dir);
		expect(map.text.length).toBeLessThanOrEqual(MAX_REPO_MAP_TOKENS * CHARS_PER_TOKEN);
		expect(map.text).toMatch(/… \d+ more files/);
	});

	it("puts recent files first and updates cache when files change", async () => {
		const dir = await makeTempDir("rm-recent-");
		await writeFile(path.join(dir, "a.v"), "module a(input x); endmodule\n");
		await writeFile(path.join(dir, "z.v"), "module z(input y); endmodule\n");

		const first = await buildRepoMap(dir, { recentFiles: ["z.v"] });
		expect(first.text.indexOf("z.v")).toBeLessThan(first.text.indexOf("a.v"));

		await writeFile(path.join(dir, "z.v"), "module z_renamed(input y2); endmodule\n");
		const future = new Date(Date.now() + 2000);
		await utimes(path.join(dir, "z.v"), future, future);

		const second = await buildRepoMap(dir, { recentFiles: ["z.v"] });
		expect(second.text).toContain("z_renamed(y2)");
	});

	it("ranks matching paths, declarations, and use sites before recent files when query is given, while empty query keeps default output", async () => {
		const dir = await makeTempDir("rm-query-");
		await mkdir(path.join(dir, "rtl"), { recursive: true });
		await mkdir(path.join(dir, "py"), { recursive: true });
		await writeFile(path.join(dir, "aaa_recent.v"), "module aaa_recent(input clk); endmodule\n");
		await writeFile(path.join(dir, "rtl/gain_reg_dec.sv"), "module gain_reg_dec(input logic clk);\n\tlogic [15:0] gain_reg;\nendmodule\n");
		await writeFile(path.join(dir, "py/driver.py"), "class Scope:\n\tdef write_reg(self):\n\t\treturn 'gain_reg'\n");

		const baseline = await buildRepoMap(dir, { recentFiles: ["aaa_recent.v"] });
		const emptyQuery = await buildRepoMap(dir, { recentFiles: ["aaa_recent.v"], query: "   " });
		expect(emptyQuery.text).toBe(baseline.text);

		const queried = await buildRepoMap(dir, { recentFiles: ["aaa_recent.v"], query: "gain_reg" });
		expect(queried.text.indexOf("rtl/gain_reg_dec.sv")).toBeLessThan(queried.text.indexOf("aaa_recent.v"));
		expect(queried.text.indexOf("py/driver.py")).toBeLessThan(queried.text.indexOf("aaa_recent.v"));
		expect(queried.text).toContain("L2: logic [15:0] gain_reg;");
		expect(queried.text).toContain("L3: return 'gain_reg'");
		expect(queried.text.length).toBeLessThanOrEqual(MAX_REPO_MAP_TOKENS * CHARS_PER_TOKEN);
	});

	it("exposes optional query arg on repo_map tool and passes it through", async () => {
		const dir = await makeTempDir("rm-tool-");
		await writeFile(path.join(dir, "a.v"), "module a(input clk); endmodule\n");
		await writeFile(path.join(dir, "z_target.v"), "module z_target(input rst); endmodule\n");

		const tool = createRepoMapTool(() => ["a.v"]);
		expect(tool.args).toEqual([
			expect.objectContaining({ name: "query", required: false }),
		]);
		const res = await tool.run({ query: "z_target" }, { workspace: dir, commands: { compile: [], simulate: [] }, exec: async () => ({ code: 0, stdout: "", stderr: "", timedOut: false, notFound: false }) });
		expect(res.ok).toBe(true);
		expect(res.text.indexOf("z_target.v")).toBeLessThan(res.text.indexOf("a.v"));
	});

	it("finds query lines in non-summarized text files on a cold cache", async () => {
		const dir = await makeTempDir("rm-xdc-");
		await writeFile(path.join(dir, "top.v"), "module top(input clk);\nendmodule\n");
		await writeFile(path.join(dir, "board.xdc"), "set_property PACKAGE_PIN W5 [get_ports clk]\n");
		await writeFile(path.join(dir, "timing.sdc"), "create_clock -period 10 [get_ports clk]\n");

		const pins = await buildRepoMap(dir, { query: "PACKAGE_PIN" });
		expect(pins.text).toMatch(/board\.xdc\n\s+L1: set_property PACKAGE_PIN/);
		clearRepoMapCache();
		const clocks = await buildRepoMap(dir, { query: "create_clock" });
		expect(clocks.text).toMatch(/timing\.sdc\n\s+L1: create_clock/);
	});
});
