// RV5: after a failed simulation, run_sim states comparisons that the simulated widths make impossible, read from the
// compiled Icarus file. Synthetic designs only; the recorded t05 runs are checked by scripts/replay-sim-widths.ts.
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withIcarusOnPath } from "../desktop/icarus-path.mjs";
import { literalValue, parseVvp, widthFacts } from "../src/tools/sim_widths.ts";
import { runSim } from "../src/tools/run_sim.ts";
import { tbSkeleton } from "../src/tools/tb_skeleton.ts";
import { tbChecks } from "../src/tools/tb_checks.ts";
import { realExec } from "../src/tools/index.ts";
import type { ToolContext } from "../src/types.ts";

for (const [k, v] of Object.entries(withIcarusOnPath(process.env as Record<string, string>))) if (typeof v === "string") process.env[k] = v;
const hasIcarus = spawnSync("iverilog", ["-V"], { windowsHide: true }).status === 0;

let root: string;
let ctx: ToolContext;
beforeEach(async () => {
	root = await mkdtemp(path.join(os.tmpdir(), "rv5-"));
	ctx = { workspace: root, exec: realExec, commands: { compile: ["iverilog", "-g2012", "-o", "{out}", "{files}"], simulate: ["vvp", "{out}"] } } as ToolContext;
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
const put = (rel: string, text: string) => writeFile(path.join(root, rel), text);

/** A pulse after LIMIT clocks, its counter sized $clog2(LIMIT) + EXTRA bits. */
const pulse = (extra = 0) => `module pulse_after #(parameter LIMIT = 100, parameter WIDTH = $clog2(LIMIT) + ${extra}) (
  input clk, input rst, output reg done);
  reg [WIDTH-1:0] count;
  always @(posedge clk)
    if (rst) begin count <= 0; done <= 0; end
    else if ($unsigned(count) == LIMIT) done <= 1;
    else count <= count + 1;
endmodule
`;
/** A bench that waits a while and fails when done never rose (or always fails, to call the facts). */
const bench = (instances: string, always = false) => `module tb;
  reg clk = 0, rst = 1;
  always #5 clk = ~clk;
${instances}
  initial begin
    #20 rst = 0;
    #600;
    if (${always ? "1" : "!d1"}) $display("FAIL done never rose"); else $display("PASS done");
    $finish;
  end
endmodule
`;
const one = (limit: number) => `  wire d1; pulse_after #(.LIMIT(${limit})) u1 (.clk(clk), .rst(rst), .done(d1));`;
const facts = (text: string) => text.split("\n").filter((line) => /can never be true|is always true|can never pass|決して|常に成り立ちます/.test(line));

describe.skipIf(!hasIcarus)("RV5 run_sim with Icarus", () => {
	it("states the counter width at LIMIT = 8 and 16, in English and Japanese, before the other hints", async () => {
		await put("p.sv", pulse());
		for (const [limit, bits, max] of [[8, 3, 7], [16, 4, 15]] as const) {
			await put("tb.sv", bench(one(limit)));
			const r = await runSim.run({ files: "p.sv tb.sv" }, ctx);
			expect(r.ok).toBe(false);
			expect(facts(r.text)).toEqual([`With LIMIT = ${limit}, \`count\` is ${bits} bits (0 to ${max}), so \`$unsigned(count) == LIMIT\` can never be true (p.sv:6).`]);
			const ja = await runSim.run({ files: "p.sv tb.sv" }, { ...ctx, ja: true });
			expect(facts(ja.text)).toEqual([`LIMIT = ${limit} のとき、\`count\` は ${bits} ビット（0〜${max}）なので、\`$unsigned(count) == LIMIT\` は決して成り立ちません（p.sv:6）。`]);
			// Facts come right after the failure lines.
			const lines = r.text.split("\n");
			expect(lines.indexOf(facts(r.text)[0]!)).toBe(lines.findIndex((l) => l.startsWith("FAIL")) + 1);
		}
	});
	it("fires for an unrelated FIFO whose count is $clog2(DEPTH) bits and an unrelated timer", async () => {
		await put("fifo.sv", `module fifo #(parameter DEPTH = 16) (input clk, input push, output full);
  reg [$clog2(DEPTH)-1:0] count = 0;
  always @(posedge clk) if (push) count <= count + 1;
  assign full = (count == DEPTH);
endmodule
module timer #(parameter PERIOD = 20) (input clk, output reg tick);
  reg [3:0] ticks = 0;
  always @(posedge clk) begin
    tick <= 0;
    if (ticks >= PERIOD) begin ticks <= 0; tick <= 1; end else ticks <= ticks + 1;
  end
endmodule
`);
		await put("tb.sv", bench(`  wire full, t; wire d1 = 0; fifo f (.clk(clk), .push(1'b1), .full(full)); timer m (.clk(clk), .tick(t));`, true));
		const r = await runSim.run({ files: "fifo.sv tb.sv" }, ctx);
		expect(facts(r.text)).toEqual([
			"With DEPTH = 16, `count` is 4 bits (0 to 15), so `count == DEPTH` can never be true (fifo.sv:4).",
			"With PERIOD = 20, `ticks` is 4 bits (0 to 15), so `ticks >= PERIOD` can never be true (fifo.sv:10).",
		]);
	});
	it("fires for a 4-bit output checked against 8'hFF in a generated bench, once per signal", async () => {
		await put("dff.v", "module dff #(parameter SIZE = 4) (input clk, input reset, input [SIZE-1:0] d, output reg [SIZE-1:0] q);\n  always @(posedge clk) q <= reset ? 0 : d;\nendmodule\n");
		expect((await tbSkeleton.run({ design: "dff.v", path: "tb_dff.v" }, ctx)).ok).toBe(true);
		expect((await tbChecks.run({ path: "tb_dff.v", content: "d = 4'hF; tick;\ncheck_hex(\"q\", q, 8'hFF);\ncheck_hex(\"q\", q, 8'hF0);\ncheck_hex(\"q\", q, 4'hF);" }, ctx)).ok).toBe(true);
		const r = await runSim.run({ files: "dff.v tb_dff.v" }, ctx);
		expect(r.ok).toBe(false);
		const [fact] = facts(r.text);
		expect(fact).toMatch(/^`q` is 4 bits \(0 to 15\), so `check_hex\("q", q, 8'hFF\)` can never pass \(tb_dff\.v:\d+; 1 more check of `q` like it\)\.$/);
		const ja = facts((await runSim.run({ files: "dff.v tb_dff.v" }, { ...ctx, ja: true })).text);
		expect(ja).toHaveLength(1);
		expect(ja[0]).toMatch(/^`q` は 4 ビット（0〜15）なので、`check_hex\("q", q, 8'hFF\)` は決して合格しません（tb_dff\.v:\d+。`q` の同様のチェックがほかに 1 件）。$/);
	});
	it("stays silent at the default value, for a correctly sized counter, a signed signal and two instances of different widths", async () => {
		const silent = async (design: string, instances: string) => {
			await put("p.sv", design);
			await put("tb.sv", bench(instances, true));
			const r = await runSim.run({ files: "p.sv tb.sv" }, ctx);
			expect(r.ok).toBe(false);
			expect(facts(r.text)).toEqual([]);
		};
		await silent(pulse(), one(100));
		await silent(pulse(1), one(8));
		await silent(pulse(1), one(16));
		await silent(pulse().replace("reg [WIDTH-1:0] count", "reg signed [WIDTH-1:0] count"), one(8));
		await silent(pulse(), `${one(8)}\n  wire d2; pulse_after #(.LIMIT(16)) u2 (.clk(clk), .rst(rst), .done(d2));`);
	});
	it("stays silent for more than a plain name, for constants, and for a passing simulation", async () => {
		await put("p.sv", `module pulse_after #(parameter LIMIT = 8) (input clk, input rst, output reg done);
  reg [2:0] count;
  always @(posedge clk)
    if (rst) begin count <= 0; done <= 0; end
    else if (count + 1 == LIMIT) done <= 1;
    else if (LIMIT == 8 && {1'b0, count} == LIMIT) done <= 1;
    else count <= count + 1;
endmodule
`);
		await put("tb.sv", bench(one(8), true));
		expect(facts((await runSim.run({ files: "p.sv tb.sv" }, ctx)).text)).toEqual([]);
		await put("p.sv", pulse());
		await put("tb.sv", bench(one(100)).replace("#600", "#2000"));
		const passed = await runSim.run({ files: "p.sv tb.sv" }, ctx);
		expect(passed.ok).toBe(true);
		expect(facts(passed.text)).toEqual([]);
	});
});

describe("RV5 reading the compiled file", () => {
	const vvp = `#! /usr/bin/vvp
:ivl_version "12.0 (stable)";
S_1 .scope module, "tb" "tb" 3 1;
v1_0 .var "clk", 0 0;
S_2 .scope module, "u1" "pulse_after" 3 4, 4 1 0, S_1;
P_1 .param/l "LIMIT" 0 4 1, +C4<00000000000000000000000000001000>;
P_2 .param/l "NEG" 0 4 1, +C4<11111111111111111111111111111101>;
P_3 .param/str "NAME" 0 4 1, "x";
v2_0 .var "count", 2 0;
v3_0 .var/s "level", 3 0;
v4_0 .var/i "n", 31 0;
v5_0 .net "rst", 0 0, v1_0;  1 drivers
S_3 .scope begin, "$ivl_for_loop0" "$ivl_for_loop0" 4 9, 4 9 0, S_2;
v6_0 .var "count", 3 0;
    .scope S_2;
:file_names 5;
    "N/A";
    "<interactive>";
    "-";
    "tb.sv";
    "p.sv";
`;
	it("reads scopes, values and widths, and marks signed or non-integer ones", () => {
		const parsed = parseVvp(vvp)!;
		expect(parsed.files.slice(3)).toEqual(["tb.sv", "p.sv"]);
		const u1 = parsed.scopes.find((s) => s.name === "u1")!;
		expect(u1).toMatchObject({ type: "pulse_after", file: "4", parent: "S_1" });
		expect(u1.params.get("LIMIT")).toEqual({ value: 8n });
		expect(u1.params.get("NEG")).toBe("other");
		expect(u1.params.get("NAME")).toBe("other");
		expect(u1.signals.get("count")).toEqual({ width: 3, signed: false });
		expect(u1.signals.get("level")).toEqual({ width: 4, signed: true });
		expect(u1.signals.get("n")).toEqual({ width: 32, signed: true });
		expect(parsed.scopes.find((s) => s.kind === "begin")!.signals.get("count")).toEqual({ width: 4, signed: false });
	});
	it("is silent for anything that is not Icarus output, and for a name declared again in a nested block", () => {
		const source = [{ rel: "p.sv", text: "module pulse_after #(parameter LIMIT = 100) (input clk);\n  always @(posedge clk) if (count == LIMIT) ;\nendmodule\n" }];
		expect(widthFacts("not a vvp file", source, "/w")).toEqual([]);
		expect(widthFacts(undefined, source, "/w")).toEqual([]);
		expect(widthFacts(vvp, source, "/w")).toEqual([]);
		expect(widthFacts(vvp.replace(/S_3 [^\n]*\nv6_0 [^\n]*\n/, ""), source, "/w")).toEqual(["With LIMIT = 8, `count` is 3 bits (0 to 7), so `count == LIMIT` can never be true (p.sv:2)."]);
	});
	it("reads plain unsigned literals only", () => {
		expect(literalValue("8'hFF")).toBe(255n);
		expect(literalValue("4'hFF")).toBe(15n);
		expect(literalValue("'d16")).toBe(16n);
		expect(literalValue("1_000")).toBe(1000n);
		expect(literalValue("8'bxx01")).toBeUndefined();
		expect(literalValue("8'sd3")).toBeUndefined();
	});
});
