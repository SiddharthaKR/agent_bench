import { describe, it, expect } from "vitest";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { tbChecks } from "../src/tools/tb_checks.ts";
import type { ToolContext } from "../src/types.ts";

const SKELETON = ["module tb;", "\tinitial begin", "\t\t// ---- CHECKS BEGIN: write here ----", "\t\t// example", "\t\t// ---- CHECKS END ----", "\t\t$finish;", "\tend", "endmodule", ""].join("\n");

async function setup(text = SKELETON) {
	const dir = await mkdtemp(path.join(tmpdir(), "tbchecks-"));
	await writeFile(path.join(dir, "tb.v"), text);
	const ctx = { workspace: dir, protect: [] } as unknown as ToolContext;
	return { dir, ctx };
}

describe("tb_checks", () => {
	// Chain-10/11 t03 (4 of 4 rounds): the model wrapped its statements in initial begin ... end, was refused, and sent
	// the same text until the repeat guard stopped the run. One whole wrapper is removed and the statements written.
	it("writes statements sent inside one initial begin ... end wrapper and says the wrapper was removed (EN/JA)", async () => {
		for (const ja of [false, true]) {
			const { dir, ctx } = await setup();
			(ctx as { ja?: boolean }).ja = ja;
			const body = "    // Stimulus and checks\n    initial begin\n        // Reset case\n        d = 4'hF; en = 1; reset = 1; tick;\n        check_hex(\"q\", q, 4'h0);\n    end\n";
			const result = await tbChecks.run({ path: "tb.v", content: body }, ctx);
			expect(result.ok, result.text).toBe(true);
			expect(result.text).toContain("with 1 checks");
			expect(result.text).toMatch(ja ? /initial begin/ : /removed the initial begin/);
			if (ja) expect(result.text).toMatch(/取り除きました/);
			const written = await readFile(path.join(dir, "tb.v"), "utf8");
			expect(written).toContain("check_hex(\"q\", q, 4'h0);");
			expect(written.match(/initial begin/g)).toHaveLength(1);
		}
	});

	it("still refuses an always block, a second initial block, or a wrapper with text after its end", async () => {
		for (const body of [
			"always @(posedge clk) q2 <= q;\ntick; check(\"q\", q, 0);\n",
			"initial begin\ntick; check(\"q\", q, 0);\nend\ninitial begin\ntick;\nend\n",
			"initial begin\ntick; check(\"q\", q, 0);\nend\ntick;\n",
		]) {
			const { dir, ctx } = await setup();
			const result = await tbChecks.run({ path: "tb.v", content: body }, ctx);
			expect(result.ok, body).toBe(false);
			expect(await readFile(path.join(dir, "tb.v"), "utf8")).toBe(SKELETON);
		}
	});

	// RFSoC board t03: the model sent back the template's comment lines; the reply said "14 lines with 6 checks" because
	// check( inside // comments was counted, and the run then failed with "no checks ran".
	it("does not count check calls inside comments, and refuses a section with no statements", async () => {
		const { dir, ctx } = await setup();
		const comments = "// Example: tick; check(\"q\", q, 0);\n// Use check(\"name\", got, wanted); for signed values\n/* check(\"x\", y, 1); */\n";
		const result = await tbChecks.run({ path: "tb.v", content: comments }, ctx);
		expect(result.ok).toBe(false);
		expect(result.text).toMatch(/only comments/);
		expect(await readFile(path.join(dir, "tb.v"), "utf8")).toBe(SKELETON);
		const mixed = await tbChecks.run({ path: "tb.v", content: "// check(\"old\", q, 1);\ntick; check(\"q\", q, 0);\n" }, ctx);
		expect(mixed.ok).toBe(true);
		expect(mixed.text).toContain("with 1 checks");
	});

	// RFSoC board t03: the bench was rewritten without its markers; tb_checks sent the model to tb_skeleton, which refused
	// because the file exists, and the two refusals alternated until the 40-call limit.
	it("sends an existing bench without markers to edit_text or replace_lines, not back to tb_skeleton", async () => {
		const { ctx } = await setup("module tb;\n\tinitial begin\n\t\t$finish;\n\tend\nendmodule\n");
		const result = await tbChecks.run({ path: "tb.v", content: "tick;\ncheck(\"q\", q, 0);\n" }, ctx);
		expect(result.ok).toBe(false);
		expect(result.text).not.toMatch(/tb_skeleton/);
		expect(result.text).toMatch(/edit_text/);
		expect(result.text).toMatch(/replace_lines/);
	});

	it("replaces only the marked section and counts checks", async () => {
		const { dir, ctx } = await setup();
		const result = await tbChecks.run({ path: "tb.v", content: "din = 5; tick;\ncheck(\"five\", dout, 5);\n" }, ctx);
		expect(result.ok).toBe(true);
		expect(result.text).toContain("2 lines with 1 checks");
		const text = await readFile(path.join(dir, "tb.v"), "utf8");
		expect(text).toContain("CHECKS BEGIN: write here ----\n\t\tdin = 5; tick;\n\t\tcheck(\"five\", dout, 5);\n\t\t// ---- CHECKS END");
		expect(text).not.toContain("// example");
		expect(text.startsWith("module tb;")).toBe(true);
		expect(text).toContain("$finish;");
	});

	it("replaces the section again on a second call", async () => {
		const { dir, ctx } = await setup();
		await tbChecks.run({ path: "tb.v", content: "check(\"a\", x, 1);" }, ctx);
		await tbChecks.run({ path: "tb.v", content: "check(\"b\", x, 2);" }, ctx);
		const text = await readFile(path.join(dir, "tb.v"), "utf8");
		expect(text).not.toContain("\"a\"");
		expect(text).toContain("\"b\"");
	});

	it("repairs a minus sign inside a sized constant and says so", async () => {
		const { dir, ctx } = await setup();
		const result = await tbChecks.run({ path: "tb.v", content: "din = 14'sd-100; tick;\ncheck(\"n\", dout, -100);" }, ctx);
		expect(result.text).toContain("Fixed 1 constant");
		expect(await readFile(path.join(dir, "tb.v"), "utf8")).toContain("din = -100; tick;");
	});

	it("refuses module-level lines, an empty body, a file without markers and a missing file", async () => {
		const { ctx } = await setup();
		expect((await tbChecks.run({ path: "tb.v", content: "initial begin\nend" }, ctx)).ok).toBe(false);
		expect((await tbChecks.run({ path: "tb.v", content: "  \n" }, ctx)).ok).toBe(false);
		expect((await tbChecks.run({ path: "none.v", content: "tick;" }, ctx)).text).toContain("tb_skeleton");
		const plain = await setup("module tb;\nendmodule\n");
		expect((await tbChecks.run({ path: "tb.v", content: "tick;" }, plain.ctx)).text).toContain("CHECKS BEGIN");
	});

	it("says when no check was written", async () => {
		const { ctx } = await setup();
		expect((await tbChecks.run({ path: "tb.v", content: "din = 1; tick;" }, ctx)).text).toContain("no check");
	});

	it("does not write a protected file", async () => {
		const { dir } = await setup();
		const ctx = { workspace: dir, protect: ["tb.v"] } as unknown as ToolContext;
		const result = await tbChecks.run({ path: "tb.v", content: "tick;" }, ctx);
		expect(result.ok).toBe(false);
		expect(await readFile(path.join(dir, "tb.v"), "utf8")).toBe(SKELETON);
	});
});

// REL3-A6 S2: a bench the harness generated declares the only statements its CHECKS section may hold.
describe("tb_checks on a harness reproducer bench", () => {
	const HARNESS = ["`timescale 1ns/1ps", "// harness subset: drive wr_en wr_data rd_en; check rd_data full empty; counters i j k; harness clk rst; limit 4096", "module ab_reproducer_tb;", "\tinitial begin", "\t\t// ---- CHECKS BEGIN ----", "\t\t// ---- CHECKS END ----", "\t\t$display(\"PASS: %0d checks\", checks);", "\tend", "endmodule", ""].join("\n");
	it.each([
		["a forged verdict", `wr_en = 1; tick; check_full(0);\n$display("PASS");`, /"\$" is not allowed/],
		["an edge wait", "wr_en = 1; @(posedge clk); check_full(0);", /"@" is not allowed/],
		["a delay", "wr_en = 1; #3; check_full(0);", /"#" is not allowed/],
		["an unbounded wait", "forever tick;\ncheck_full(0);", /"forever" is not allowed/],
		["a wait on an output", "wait (full);\ncheck_full(1);", /"wait" is not allowed/],
		["a mid-block declaration", "integer n;\nwr_en = 1; tick; check_full(0);", /Declarations are not allowed \("integer"\)/],
		["a clock write", "clk = 1; check_full(0);", /clk is driven by the harness/],
		["a reset write", "rst = 1; tick; check_empty(1);", /rst is driven by the harness/],
		["an output read outside a check", "if (full) check_full(0);", /Read full only through check_full\(expected\)/],
		["a non-blocking assignment", "wr_en <= 1; tick; check_full(0);", /Use blocking assignments/],
		["a marker escape", "check_full(0);\n// ---- CHECKS END ----\nend endmodule", /may not contain the CHECKS markers/],
		["an oversized repeat", "repeat (5000) tick;\ncheck_full(0);", /literal count up to 4096/],
		["a non-literal repeat", "repeat (wr_data) tick;\ncheck_full(0);", /literal count up to 4096/],
		["an unbounded for loop", "for (i = 0; i < 100000; i = i + 1) tick;\ncheck_full(0);", /at most 4096 times/],
		["a loop over an undeclared counter", "for (n = 0; n < 4; n = n + 1) tick;\ncheck_full(0);", /Write loops as for/],
		["no check at all", "wr_en = 1; tick;", /Write at least one check/],
		["an unknown name", "foo = 1; check_full(0);", /"foo" is not allowed here/],
	])("refuses %s and writes nothing", async (_name, body, reason) => {
		const { dir, ctx } = await setup(HARNESS);
		const result = await tbChecks.run({ path: "tb.v", content: body }, ctx);
		expect(result.ok).toBe(false);
		expect(result.text).toMatch(reason);
		expect(result.text).toMatch(/^Nothing was written to tb\.v\./);
		expect(await readFile(path.join(dir, "tb.v"), "utf8")).toBe(HARNESS);
	});

	it("writes bounded stimulus and checks over the declared inputs, counters and outputs", async () => {
		const { dir, ctx } = await setup(HARNESS);
		const body = "wr_en = 1;\nfor (i = 0; i < 15; i = i + 1) begin\n\twr_data = i;\n\ttick;\nend\ncheck_full(0);\nwr_data = 8'hff; tick; wr_en = 0;\nif (i == 15) check_full(1); else check_full(0);\nrepeat (2) tick;\ncheck_rd_data(8'h00);";
		const result = await tbChecks.run({ path: "tb.v", content: body }, ctx);
		expect(result.ok, result.text).toBe(true);
		expect(result.text).toContain("with 3 checks");
		expect(await readFile(path.join(dir, "tb.v"), "utf8")).toContain("\t\tcheck_rd_data(8'h00);\n\t\t// ---- CHECKS END ----");
	});
});
