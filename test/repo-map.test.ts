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
		await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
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

	it("skips *.gen, *.ip_user_files, nested ipshared and hw_handoff but keeps authored .srcs and similar names", async () => {
		const dir = await makeTempDir("rm-gen-");
		const put = async (rel: string, text: string) => {
			await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
			await writeFile(path.join(dir, rel), text);
		};
		await put("proj/proj.gen/sources_1/bd/d/hdl/d_wrapper.v", "module gen_wrapper(); endmodule\n");
		await put("proj/proj.ip_user_files/ipstatic/x.v", "module ipuser(); endmodule\n");
		await put("proj/proj.srcs/sources_1/bd/d/ipshared/abcd/hdl/ip.v", "module ipshared_core(); endmodule\n");
		await put("proj/proj.srcs/sources_1/bd/d/hw_handoff/d.hwh", "hwh\n");
		await put("proj/proj.srcs/sources_1/new/top.sv", "module top(input a); endmodule\n");
		await put("synth/s.sv", "module s(); endmodule\n");
		await put("rtl/gen/g.sv", "module g(); endmodule\n");
		await put("rtl/ipshared_fifo/f.sv", "module f(); endmodule\n");
		await put("rtl/top.gen.sv", "module tg(); endmodule\n");
		const map = await buildRepoMap(dir);
		expect(map.entries.map((e) => e.path).sort()).toEqual([
			"proj/proj.srcs/sources_1/new/top.sv", "rtl/gen/g.sv", "rtl/ipshared_fifo/f.sv", "rtl/top.gen.sv", "synth/s.sv",
		]);
	});

	it("skips *.gen before the walk budget so generated output cannot drown authored RTL", async () => {
		const dir = await makeTempDir("rm-gen-budget-");
		const gen = path.join(dir, "proj/proj.gen/sources_1/bd/d/ipshared/hdl");
		await mkdir(gen, { recursive: true });
		for (let i = 0; i < 5001; i++) await writeFile(path.join(gen, `g${i}.v`), "");
		await mkdir(path.join(dir, "rtl"), { recursive: true });
		await writeFile(path.join(dir, "rtl/top.sv"), "module top(input a); endmodule\n");
		const map = await buildRepoMap(dir, { query: "top" });
		expect(map.totalFiles).toBe(1);
		expect(map.text).toContain("rtl/top.sv: top(a)");
	}, 60_000);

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

	it("puts the project's entry points before example designs and testbenches (live RFSoC-PYNQ root)", async () => {
		// The alphabetical map of the RFSoC-PYNQ root showed 7 of 441 files, all from one IP's example_designs, and the
		// model explained that example testbench instead of the board's block design.
		const dir = await makeTempDir("rm-rank-");
		const files: Record<string, string> = {
			"LICENSE": "BSD\n",
			"README.md": "# RFSoC-PYNQ\n",
			"boards/ip/address_remap_1.0/example_designs/bfm_design/address_remap_v1_0_tb.sv": "module address_remap_v1_0_tb; endmodule\n",
			"boards/ip/address_remap_1.0/example_designs/bfm_design/design.tcl": "# example\nproc create_ipi_design {} {}\n",
			"boards/ip/address_remap_1.0/hdl/address_remap_v1_0.v": "module address_remap_v1_0(input a); endmodule\n",
			"boards/rfsoc/base/base.py": "class BaseOverlay:\n\tpass\n",
			"boards/rfsoc/base/base.tcl": "# block design\nproc create_root_design {} {}\n",
			"boards/rfsoc/base/base/base.xpr": "<Project/>\n",
			"boards/rfsoc/base/base/base.srcs/sources_1/bd/base/base.bd": "{}\n",
			"boards/rfsoc/base/base/base.srcs/sources_1/bd/base/ip/base_x/base_x.xci": "{}\n",
			"boards/rfsoc/base/base/base.srcs/constrs_1/base.xdc": "create_clock -period 10 [get_ports clk]\n",
		};
		for (const [rel, text] of Object.entries(files)) {
			await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
			await writeFile(path.join(dir, rel), text);
		}
		const order = (await buildRepoMap(dir)).entries.map((e) => e.path);
		const at = (rel: string) => order.indexOf(rel);
		const entry = ["README.md", "boards/rfsoc/base/base/base.xpr", "boards/rfsoc/base/base/base.srcs/sources_1/bd/base/base.bd"];
		expect(order.slice(0, 3).sort()).toEqual([...entry].sort());
		for (const rel of ["boards/rfsoc/base/base.tcl", "boards/rfsoc/base/base.py", "boards/rfsoc/base/base/base.srcs/constrs_1/base.xdc", "boards/ip/address_remap_1.0/hdl/address_remap_v1_0.v"]) {
			expect(at(rel)).toBeLessThan(at("LICENSE"));
		}
		expect(order.slice(-2).sort()).toEqual([
			"boards/ip/address_remap_1.0/example_designs/bfm_design/address_remap_v1_0_tb.sv",
			"boards/ip/address_remap_1.0/example_designs/bfm_design/design.tcl",
		]);
		// Recent files still come first.
		const recent = (await buildRepoMap(dir, { recentFiles: ["LICENSE"] })).entries.map((e) => e.path);
		expect(recent[0]).toBe("LICENSE");
	});

	it("one long port list cannot fill the map (live address_remap_v1_0.v had 90 ports)", async () => {
		const dir = await makeTempDir("rm-long-");
		const ports = Array.from({ length: 90 }, (_, i) => `input wire s_axi_in_port_${i}`).join(", ");
		await writeFile(path.join(dir, "a_wide.v"), `module a_wide(${ports}); endmodule\n`);
		for (let i = 0; i < 12; i++) await writeFile(path.join(dir, `b_${i}.v`), `module b_${i}(input clk); endmodule\n`);
		const map = await buildRepoMap(dir);
		expect(map.shownFiles).toBe(13);
		const wide = map.text.split("\n").find((l) => l.startsWith("a_wide.v"))!;
		expect(wide.length).toBeLessThanOrEqual(200);
		expect(wide).toMatch(/a_wide\(s_axi_in_port_0, .*…/);
		expect(map.entries.find((e) => e.path === "a_wide.v")!.summary).toContain("s_axi_in_port_89");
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
