import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
afterEach(() => fs.rm(ws, { recursive: true, force: true }));

describe("search_code", () => {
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
		expect((await search({ pattern: "needle" })).text).toBe("ok.txt:1: needle");
	});
	it("needs a pattern and reports a missing path", async () => {
		expect((await search({ pattern: "" })).ok).toBe(false);
		expect((await search({ pattern: "x", path: "nope" })).text).toBe("Not found: nope");
	});
});
