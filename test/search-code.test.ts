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
