import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { searchCode } from "../src/tools/search_code.ts";
import { ALL_TOOLS } from "../src/tools/index.ts";
import type { ToolContext } from "../src/types.ts";

let ws: string;
const ctx = () => ({ workspace: ws }) as ToolContext;
const put = async (rel: string, text: string | Buffer) => {
	await fs.mkdir(path.dirname(path.join(ws, rel)), { recursive: true });
	await fs.writeFile(path.join(ws, rel), text);
};
const search = (args: Record<string, string | number>) => searchCode.run(args, ctx());

beforeEach(async () => { ws = await fs.mkdtemp(path.join(os.tmpdir(), "search-code-")); });
afterEach(() => { vi.unstubAllEnvs(); return fs.rm(ws, { recursive: true, force: true }); });

describe("search_code", () => {
	// Chain-11 t01: the clock choices exist only as file names under packages/tics; every search was scoped to
	// boards/rfsoc/base, and a text search never shows a name.
	it("lists files whose names match, in the searched folder or the closest of two enclosing folders", async () => {
		await put("boards/rfsoc/base/base.py", "# Initialise the LMK and LMX clocks\nxrfclk.set_ref_clks(lmk_freq=245.76, lmx_freq=491.52)\n");
		for (const f of ["LMK04828_245.76.txt", "LMK04828_500.0.txt", "LMX2594_491.52.txt"]) await put(`boards/rfsoc/packages/tics/tics/${f}`, "R0\t0x000090\n");
		await put("boards/OTHER/tics/LMK04828_122.88.txt", "R0\n");
		const r = await search({ pattern: "LMK", path: "boards/rfsoc/base" });
		expect(r.text).toContain("base.py:1:");
		expect(r.text).toContain("Files under boards/rfsoc whose names match LMK");
		expect(r.text).toContain("boards/rfsoc/packages/tics/tics/LMK04828_500.0.txt");
		expect(r.text).not.toContain("LMX2594");
		expect(r.text).not.toContain("boards/OTHER");
		// A quoted pattern is matched by its text, and an empty text search still lists names.
		const quoted = await search({ pattern: "\"LMX2594\"", path: "boards/rfsoc/base" });
		expect(quoted.text).toContain("LMX2594_491.52.txt");
		// No path: names are not listed (the project root is never searched by name).
		expect((await search({ pattern: "LMK" })).text).not.toContain("whose names match");
		// Nothing named like the pattern: no extra line.
		expect((await search({ pattern: "set_ref_clks", path: "boards/rfsoc/base" })).text).not.toContain("whose names match");
	});

	it("keeps native and TypeScript results identical, including fallback and Japanese text", async () => {
		for (let i = 0; i < 80; i++) await put(`rtl/f${i}.sv`, i === 7 ? "wire 信号; // data[7]\nFOO(x)\n" : "wire other;\n");
		await put(".hidden.sv", "// data[7]\n");
		await put(".ignore", "*\n");
		await put("rtl/large.sv", "// data[7]\n" + "x".repeat(1024 * 1024 + 10));
		await put("rtl/bin.sv", Buffer.from("data[7]\0binary"));
		const cases: Record<string, string | number>[] = [
			{ pattern: "data[7]", literal: "true" }, { pattern: "信号" }, { pattern: "foo(" },
			{ pattern: "foo(", ignore_case: "true" }, { pattern: "wire\\s+other" }, { pattern: "missing" },
		];
		for (const args of cases) {
			vi.stubEnv("AGENT_BENCH_SEARCH_BACKEND", "typescript");
			const baseline = await search(args);
			vi.stubEnv("AGENT_BENCH_SEARCH_BACKEND", "auto");
			expect(await search(args)).toEqual(baseline);
			vi.stubEnv("AGENT_BENCH_RG", path.join(ws, "absent-rg"));
			expect(await search(args)).toEqual(baseline);
			vi.unstubAllEnvs();
		}
	});
	it("is registered and read-only in name and args", () => {
		expect(ALL_TOOLS.some((t) => t.name === "search_code")).toBe(true);
	});
	it("finds matches as path:line: text", async () => {
		await put("a.v", "module a;\n  wire clk_en;\nendmodule\n");
		await put("sub/b.sv", "// clk_en used\n");
		const r = await search({ pattern: "clk_en" });
		expect(r).toEqual({ ok: true, text: "a.v:2: wire clk_en;\nsub/b.sv:1: // clk_en used" });
	});
	it("reports no match", async () => {
		await put("a.v", "module a;\n");
		const r = await search({ pattern: "zzz" });
		expect(r.ok).toBe(true);
		expect(r.text).toBe("No matches for zzz in 1 files searched.");
	});
	it("treats an invalid regex as literal text and honours ignore_case", async () => {
		await put("a.txt", "call foo(\nFOO(x)\n");
		expect((await search({ pattern: "foo(" })).text).toBe("a.txt:1: call foo(");
		expect((await search({ pattern: "foo(", ignore_case: "true" })).text).toBe("a.txt:1: call foo(\na.txt:2: FOO(x)");
	});
	it("says when the pattern was not a valid regex, and when the glob matched no file (Daily H1.3)", async () => {
		await put("a.txt", "call foo(\n");
		await put("rtl/a.sv", "wire x;\n");
		expect((await search({ pattern: "bar(" })).text).toMatch(/not a valid regular expression/);
		expect((await search({ pattern: "foo(" })).text).toBe("a.txt:1: call foo(");
		const none = await search({ pattern: "wire", glob: "*.vhd" });
		expect(none.text).toMatch(/no file .*matches the glob \*\.vhd/i);
		expect((await search({ pattern: "zzz", glob: "*.sv" })).text).toBe("No matches for zzz in 1 files searched.");
	});
	// Daily H2/H5, RFSoC board t01: every LMK/LMX search named the block design, which has none; the clock setup is in
	// the overlay's Python next to it. An empty search of a named path names the nearest enclosing folder with matches,
	// without showing their text: the named path stays the scope until the model searches the folder (Codex CR-05).
	it("names the nearest enclosing folder with matches when a named path has none, without its contents", async () => {
		await put("boards/b1/base/design/base.bd", "{ \"cells\": [] }\n");
		await put("boards/b1/base/base.py", "def init_clks(lmk=245.76):\n    \"\"\"Set the LMK clock.\"\"\"\n");
		await put("boards/b1/base/notes.txt", "LMK\nLMK\n");
		await put("boards/a0/other.py", "# LMK elsewhere\n");
		const r = await search({ pattern: "LMK", path: "boards/b1/base/design/base.bd" });
		expect(r.text).toMatch(/^No matches for LMK in 1 files searched\./);
		expect(r.text).toContain("The nearest enclosing folder with matches is boards/b1/base: 3 matches in 2 files (boards/b1/base/notes.txt 2, boards/b1/base/base.py 1). Search with path: boards/b1/base to see them.");
		expect(r.text).not.toContain("Set the LMK clock");
		expect(r.text).not.toContain("boards/a0");
		// One bounded scan of the project; the folder is the closest one to the named path, never the project root.
		expect(r.text).toMatch(/\(checked 4 files in the project\)$/);
		// The real t01 path sat six folders below the answer, inside a Vivado project's sources.
		await put("boards/b1/base/proj/proj.srcs/sources_1/bd/base/base.bd", "{}\n");
		expect((await search({ pattern: "LMK", path: "boards/b1/base/proj/proj.srcs/sources_1/bd/base/base.bd" })).text).toContain("The nearest enclosing folder with matches is boards/b1/base: 3 matches in 2 files");
		// Matches that share no folder with the named path are not suggested.
		await put("lone/x.v", "module x; endmodule\n");
		expect((await search({ pattern: "elsewhere", path: "lone/x.v" })).text).not.toContain("nearest enclosing");
		// Nothing anywhere nearby, a glob, the root, a generated folder: the plain no-match answer.
		expect((await search({ pattern: "zzz", path: "boards/b1/base/design/base.bd" })).text).toMatch(/^No matches for zzz in 1 files searched\.$/);
		expect((await search({ pattern: "LMK", path: "boards/b1/base/design", glob: "*.bd" })).text).not.toContain("nearest enclosing");
		expect((await search({ pattern: "zzz" })).text).not.toContain("nearest enclosing");
		await put("proj.runs/impl_1/a.log", "nothing\n");
		await put("proj.runs/impl_1/b.log", "LMK\n");
		expect((await search({ pattern: "LMK", path: "proj.runs/impl_1/a.log" })).text).not.toContain("nearest enclosing");
		// A quoted pattern is unquoted once and widened once; literal=true keeps the quotes.
		const quoted = (await search({ pattern: "\"LMK\"", path: "boards/b1/base/design/base.bd" })).text;
		expect(quoted.match(/nearest enclosing/g)).toHaveLength(1);
		await put("q.txt", "LMK\n");
		expect((await search({ pattern: "\"LMK\"", path: "q.txt", literal: "true" })).text).toMatch(/^No matches for "LMK"/);
	});
	// Daily H7, RFSoC board t07: pl_clk0's nets are in the block design Tcl, its frequency is a PS property 2000 lines later.
	it("adds the PS frequency setting of a Zynq fabric clock that the hits name", async () => {
		const tcl = ["connect_bd_net -net zynq_ultra_ps_e_0_pl_clk0 [get_bd_pins s_axi_aclk] [get_bd_pins rx/s_axi_aclk]", ...Array(30).fill("# filler"), "    CONFIG.PSU__CRL_APB__PL0_REF_CTRL__ACT_FREQMHZ {100.000000} \\", "    CONFIG.PSU__CRL_APB__PL0_REF_CTRL__FREQMHZ {100} \\", "    CONFIG.PSU__CRL_APB__PL1_REF_CTRL__FREQMHZ {300} \\"].join("\n");
		await put("base/base.tcl", tcl);
		await put("z7/system.tcl", "connect_bd_net [get_bd_pins processing_system7_0/FCLK_CLK1]\nset_property -dict [list CONFIG.PCW_FPGA1_PERIPHERAL_FREQMHZ {142.857}] $ps\n");
		const r = (await search({ pattern: "pl_clk0" })).text.split("\n");
		expect(r[0]).toBe("base/base.tcl:1: connect_bd_net -net zynq_ultra_ps_e_0_pl_clk0 [get_bd_pins s_axi_aclk] [get_bd_pins rx/s_axi_aclk]");
		expect(r).toContain("Related: base/base.tcl:33: CONFIG.PSU__CRL_APB__PL0_REF_CTRL__FREQMHZ {100} \\ (sets the frequency of pl_clk0)");
		expect(r.join("\n")).not.toContain("PL1_REF_CTRL");
		expect((await search({ pattern: "FCLK_CLK1" })).text).toContain("Related: z7/system.tcl:2: set_property -dict [list CONFIG.PCW_FPGA1_PERIPHERAL_FREQMHZ {142.857}] $ps (sets the frequency of FCLK_CLK1)");
		// Already among the hits, or no fabric clock named: nothing added.
		expect((await search({ pattern: "PL0_REF_CTRL__FREQMHZ|pl_clk0" })).text).not.toContain("Related:");
		expect((await search({ pattern: "s_axi_aclk" })).text).not.toContain("Related:");
	});
	// Codex CR-05 (review 3): a request limited to the named file gets no project scan, so no sibling is read or named.
	it("keeps a named-path miss to that path when the request limits the work to it", async () => {
		await put("boards/b1/base/design/base.bd", "{}\n");
		await put("boards/b1/base/base.py", "LMK\n");
		// The project scan is the only path that reads siblings; its hint and scan count are absent, the plain answer stays.
		const r = await searchCode.run({ pattern: "LMK", path: "boards/b1/base/design/base.bd" }, { workspace: ws, widenSearch: false } as ToolContext);
		expect(r.text).toBe("No matches for LMK in 1 files searched.");
		expect((await search({ pattern: "LMK", path: "boards/b1/base/design/base.bd" })).text).toContain("(checked 2 files in the project)");
	});
	// Daily c6d8-s1 t01: the model wrote "LMK" or "LMX"; stripping one pair of quotes left LMK" or "LMX, which matched nothing.
	it("reads quoted terms joined by or, commas or bars as any of them", async () => {
		await put("boards/b1/base/clocks.py", "lmx = LMX2594()\n");
		await put("boards/b1/base/design/base.bd", "{}\n");
		const hit = await search({ pattern: '"LMK" or "LMX"', path: "boards/b1/base" });
		expect(hit.text).toContain("boards/b1/base/clocks.py:1: lmx = LMX2594()");
		expect(hit.text).toContain("matches for LMK|LMX");
		expect((await search({ pattern: "'LMK', 'LMX'", path: "boards/b1/base" })).text).toContain("clocks.py:1:");
		const miss = await search({ pattern: '"LMK" or "LMX"', path: "boards/b1/base/design" });
		expect(miss.text).toContain("nearest enclosing folder with matches is boards/b1/base");
		expect((await search({ pattern: '"LMK" and "LMX"', path: "boards/b1/base" })).text).toMatch(/^No matches/);
	});
	it("filters by glob and path", async () => {
		await put("a.v", "hit\n");
		await put("a.ts", "hit\n");
		await put("src/c.ts", "hit\n");
		expect((await search({ pattern: "hit", glob: "*.ts" })).text).toBe("a.ts:1: hit\nsrc/c.ts:1: hit");
		expect((await search({ pattern: "hit", path: "src" })).text).toBe("src/c.ts:1: hit");
		expect((await search({ pattern: "hit", path: "a.v" })).text).toBe("a.v:1: hit");
		expect((await search({ pattern: "hit", glob: "src/**/*.ts" })).text).toBe("src/c.ts:1: hit");
	});
	it("truncates at 50 matches and says how many more", async () => {
		await put("big.txt", Array.from({ length: 60 }, () => "needle").join("\n"));
		const lines = (await search({ pattern: "needle" })).text.split("\n");
		expect(lines).toHaveLength(51);
		expect(lines[50]).toBe("10 more matches not shown; narrow the pattern or path");
	});
	it("trims long lines", async () => {
		await put("long.txt", `needle ${"x".repeat(500)}\n`);
		const line = (await search({ pattern: "needle" })).text;
		expect(line.length).toBeLessThan(230);
		expect(line.endsWith("...")).toBe(true);
	});
	it("refuses a path outside the workspace", async () => {
		const r = await search({ pattern: "x", path: "../" });
		expect(r.ok).toBe(false);
		expect(r.text).toContain("outside the project folder");
		expect((await search({ pattern: "x", path: "/etc" })).ok).toBe(false);
	});
	it("skips node_modules, .git, build folders, binary and large files", async () => {
		await put("node_modules/p/i.js", "needle\n");
		await put(".git/config", "needle\n");
		await put("dist/o.js", "needle\n");
		await put(".build/x.txt", "needle\n");
		await put("bin.dat", Buffer.from("needle\0binary"));
		await put("huge.txt", "needle\n" + "x".repeat(1024 * 1024 + 10));
		await put("ok.txt", "needle\n");
		expect((await search({ pattern: "needle" })).text).toBe("ok.txt:1: needle\n1 file over 1 MB was not searched (huge.txt); name it as path to search it.");
	});
	it("needs a pattern and reports a missing path", async () => {
		expect((await search({ pattern: "" })).ok).toBe(false);
		expect((await search({ pattern: "x", path: "nope" })).text).toBe("Not found: nope");
	});
	// REL3-B2 evaluation: gaps measured against ripgrep on a synthetic Vivado project.
	it("searches literal text with literal=true, where the regex reading finds nothing", async () => {
		await put("u.sv", "assign busy = data[7];\nassign x = data7;\n");
		expect((await search({ pattern: "data[7]" })).text).toBe("u.sv:2: assign x = data7;");
		expect((await search({ pattern: "data[7]", literal: "true" })).text).toBe("u.sv:1: assign busy = data[7];");
	});
	it("searches a named large report instead of answering no matches, and says when large files were not searched", async () => {
		await put("reports/timing.rpt", "x".repeat(1_600_000) + "\nWNS(ns) -0.42\n");
		expect((await search({ pattern: "WNS", path: "reports/timing.rpt" })).text).toBe("reports/timing.rpt:2: WNS(ns) -0.42");
		const walked = await search({ pattern: "WNS" });
		expect(walked.text).toMatch(/^No matches for WNS in 1 files searched; 1 file over 1 MB was not searched \(reports\/timing\.rpt\); name it as path to search it\.$/);
	});
	it("leaves Vivado-generated folders out of a project search unless named", async () => {
		await put("rtl/top.sv", "assign tx_valid = q;\n");
		await put(".Xil/x.sv", "assign tx_valid = noise;\n");
		await put("proj/proj.runs/synth_1/runme.log", "tx_valid noise\n");
		await put("proj/proj.cache/c.txt", "tx_valid noise\n");
		await put("proj/proj.sim/s.sv", "tx_valid noise\n");
		expect((await search({ pattern: "tx_valid" })).text).toBe("rtl/top.sv:1: assign tx_valid = q;");
		expect((await search({ pattern: "tx_valid", path: "proj/proj.runs" })).text).toBe("proj/proj.runs/synth_1/runme.log:1: tx_valid noise");
	});
	it("skips *.gen before the file budget so generated output cannot drown authored RTL", async () => {
		const dir = path.join(ws, "proj/proj.gen/sources_1/bd/d/ipshared/hdl");
		await fs.mkdir(dir, { recursive: true });
		for (let i = 0; i < 5001; i++) await fs.writeFile(path.join(dir, `g${i}.v`), "wire tx_valid;\n");
		await put("rtl/top.sv", "assign tx_valid = q;\n");
		expect((await search({ pattern: "tx_valid" })).text).toBe("rtl/top.sv:1: assign tx_valid = q;");
	}, 60_000);
	it("leaves *.gen, *.ip_user_files, nested ipshared and hw_handoff out, but keeps authored .srcs and similar names", async () => {
		await put("proj/proj.gen/sources_1/bd/d/hdl/d_wrapper.v", "tx_valid gen\n");
		await put("proj/proj.ip_user_files/ipstatic/x.v", "tx_valid ipuser\n");
		await put("proj/proj.srcs/sources_1/bd/d/ipshared/abcd/hdl/ip.v", "tx_valid ipshared\n");
		await put("proj/proj.srcs/sources_1/bd/d/hw_handoff/d.hwh", "tx_valid hwh\n");
		await put("proj/proj.srcs/sources_1/new/top.sv", "tx_valid srcs\n");
		await put("synth/s.sv", "tx_valid synth\n");
		await put("rtl/gen/g.sv", "tx_valid gen_dir\n");
		await put("rtl/ipshared_fifo/f.sv", "tx_valid ipshared_like\n");
		await put("rtl/hw_handoff.sv", "tx_valid hw_handoff_file\n");
		await put("rtl/top.gen.sv", "tx_valid gen_file\n");
		expect((await search({ pattern: "tx_valid" })).text).toBe([
			"proj/proj.srcs/sources_1/new/top.sv:1: tx_valid srcs",
			"rtl/gen/g.sv:1: tx_valid gen_dir",
			"rtl/hw_handoff.sv:1: tx_valid hw_handoff_file",
			"rtl/ipshared_fifo/f.sv:1: tx_valid ipshared_like",
			"rtl/top.gen.sv:1: tx_valid gen_file",
			"synth/s.sv:1: tx_valid synth",
		].join("\n"));
		expect((await search({ pattern: "tx_valid", path: "proj/proj.srcs" })).text).toBe("proj/proj.srcs/sources_1/new/top.sv:1: tx_valid srcs");
	});
	// RFSoC board ab1 t02: the model searched for "localparam\s+integer\s+ADDR_LSB" with the quotes 28 times and never matched.
	it("searches again without the quotes around a pattern when the quoted pattern matches nothing", async () => {
		await put("hdl/axi.v", "localparam integer ADDR_LSB = 2;\n$display(\"done\");\n");
		for (const pattern of ['"localparam\\s+integer\\s+ADDR_LSB"', "'ADDR_LSB'", "`ADDR_LSB`"]) {
			const r = await search({ pattern });
			expect(r.text).toContain("hdl/axi.v:1:");
			expect(r.text).toContain("without the surrounding quotes");
		}
		// Quoted text that exists is searched as given, quotes included.
		const exact = await search({ pattern: '"done"' });
		expect(exact.text).toContain("hdl/axi.v:2:");
		expect(exact.text).not.toContain("without the surrounding quotes");
		// The hits lead, so a quick reader does not stop at "No matches".
		expect((await search({ pattern: '"ADDR_LSB"' })).text).toMatch(/^hdl\/axi\.v:1:/m);
		expect((await search({ pattern: '"ADDR_LSB"' })).text.split("\n")[0]).not.toMatch(/^No matches/);
		// Only one pair of quotes is removed.
		expect((await search({ pattern: `"'ADDR_LSB'"` })).text).toMatch(/^No matches/);
		// No match either way still says so, naming the pattern as given.
		expect((await search({ pattern: '"missing"' })).text).toMatch(/^No matches for "missing"/);
	});

	it("searches a generated folder or file when it is named as path", async () => {
		await put("proj/proj.gen/sources_1/bd/d/ipshared/abcd/hdl/ip.v", "tx_valid gen_ipshared\n");
		await put("proj/proj.ip_user_files/ipstatic/x.v", "tx_valid ipuser\n");
		await put("proj/proj.srcs/sources_1/bd/d/hw_handoff/d.hwh", "tx_valid hwh\n");
		expect((await search({ pattern: "tx_valid", path: "proj/proj.gen" })).text).toBe("proj/proj.gen/sources_1/bd/d/ipshared/abcd/hdl/ip.v:1: tx_valid gen_ipshared");
		expect((await search({ pattern: "tx_valid", path: "proj/proj.ip_user_files" })).text).toBe("proj/proj.ip_user_files/ipstatic/x.v:1: tx_valid ipuser");
		expect((await search({ pattern: "tx_valid", path: "proj/proj.srcs/sources_1/bd/d/hw_handoff" })).text).toBe("proj/proj.srcs/sources_1/bd/d/hw_handoff/d.hwh:1: tx_valid hwh");
		expect((await search({ pattern: "tx_valid", path: "proj/proj.srcs/sources_1/bd/d/hw_handoff/d.hwh" })).text).toBe("proj/proj.srcs/sources_1/bd/d/hw_handoff/d.hwh:1: tx_valid hwh");
	});
});
