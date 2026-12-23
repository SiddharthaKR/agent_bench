import { assert } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "vitest";
import { editIntegrity } from "../src/tools/edit_integrity.ts";

const fifo = readFileSync("test/fixtures/projects/fifo-active-srcset/hw/rtl/sync_fifo.sv", "utf8");
const pair = (n: string) => ({
	before: readFileSync(`evals/d3/replay/${n}-before.sv`, "utf8"),
	after: readFileSync(`evals/d3/replay/${n}-after.sv`, "utf8"),
});
const run = (before: string | undefined, after: string) => editIntegrity({ path: "x.sv", before, after });
const sub = (s: string, from: string, to: string) => {
	assert.ok(s.includes(from), `fixture lacks ${from}`);
	return s.replace(from, to);
};

describe("editIntegrity replays", () => {
	it("d2-4-r3 reports the removed rd_data assign and the lost driver", () => {
		const { before, after } = pair("d2-4-r3");
		const r = run(before, after);
		assert.match(r.text, /Removed and not re-added: 20\| assign rd_data = mem\[rd_ptr\[AW-1:0\]\];/);
		assert.match(r.text, /rd_data \(output\) had a driver before this edit and has none now\./);
		assert.ok(!/assign full/.test(r.text), "a modified assign is not a deletion");
	});
	it("d2-5-r3 reports wr_ptr losing its operational update", () => {
		const { before, after } = pair("d2-5-r3");
		const r = run(before, after);
		assert.match(r.text, /wr_ptr is now assigned only under reset; before this edit it was also updated at line 29 \(wr_ptr <= wr_ptr \+ 1'b1;\)/);
		assert.match(r.text, /new_wr_ptr is assigned instead/);
	});
	it("d2-3-r3 (verified refactor to cnt <= cnt + inc - dec) is silent", () => {
		const { before, after } = pair("d2-3-r3");
		assert.equal(run(before, after).text, "");
	});
	it("prints the replay table", () => {
		const names = ["d2-3-r1", "d2-3-r2", "d2-3-r3", "d2-4-r1", "d2-4-r2", "d2-4-r3", "d2-5-r1", "d2-5-r2", "d2-5-r3", "d2-6-ja-r1", "d2-6-ja-r2", "d2-6-ja-r3"];
		for (const n of names) {
			const { before, after } = pair(n);
			const r = run(before, after);
			console.log(`${n}: ${r.abstained ? `ABSTAIN ${r.abstained}` : r.findings.join(" || ") || "(nothing)"}`);
		}
	});
});

describe("editIntegrity controls", () => {
	it("is silent for identical, reindented, CRLF and Japanese-comment text", () => {
		assert.equal(run(fifo, fifo).text, "");
		assert.equal(run(fifo, fifo.replace(/\t/g, "        ")).text, "");
		assert.equal(run(fifo, fifo.replace(/\n/g, "\r\n")).text, "");
		assert.equal(run(fifo, `// 同期FIFO、深さは2の累乗\n${fifo.replace("assign empty", "// 空判定\n\tassign empty")}`).text, "");
		assert.equal(run(undefined, fifo).text, "");
	});
	it("abstains on generate blocks and macros", () => {
		const gen = fifo.replace("always_ff", "generate for (genvar i=0;i<2;i++) begin : g end endgenerate\n\talways_ff");
		assert.ok(run(fifo, gen).abstained);
		assert.ok(run(fifo, `\`define X 1\n${fifo}`).abstained);
	});
	it("accepts always_comb and always vs always_ff, and assign -> always_comb", () => {
		const alt = sub(fifo, "assign empty = wr_ptr == rd_ptr;", "always_comb empty = (wr_ptr == rd_ptr);");
		assert.equal(run(fifo, alt).text, "");
		assert.equal(run(fifo, alt.replace("always_ff @(posedge clk)", "always @(posedge clk)")).text, "");
	});
	it("accepts a restructured counter enable and a skid buffer refactor", () => {
		const cnt = (cond: string) => `module c(input logic clk, input logic rst, input logic en, input logic clr, output logic [3:0] q);
	always_ff @(posedge clk) begin
		if (rst) q <= '0;
		else ${cond}
	end
endmodule`;
		assert.equal(run(cnt("if (en && !clr) q <= q + 1'b1; else if (clr) q <= '0;"), cnt("begin if (clr) q <= '0; else if (en) q <= q + 1'b1; end")).text, "");
		const skid = (body: string) => `module skid(input logic clk, input logic rst_n, input logic v_i, output logic r_o, input logic [7:0] d_i, output logic v_o, input logic r_i, output logic [7:0] d_o);
	logic full;
	assign r_o = !full;
	assign v_o = full | v_i;
	assign d_o = d_q;
	logic [7:0] d_q;
	always_ff @(posedge clk or negedge rst_n) begin
		if (!rst_n) begin full <= 1'b0; d_q <= '0; end
		else begin ${body} end
	end
endmodule`;
		assert.equal(
			run(skid("if (v_i && r_o) begin d_q <= d_i; full <= !r_i; end else if (r_i) full <= 1'b0;"), skid("if (r_o && v_i) begin d_q <= d_i; end\n if (v_i && r_o) full <= !r_i; else if (r_i) full <= 1'b0;")).text,
			"",
		);
	});
	it("flags a deleted output assign", () => {
		const r = run(fifo, sub(fifo, "\tassign empty = wr_ptr == rd_ptr;\n", ""));
		assert.match(r.text, /empty \(output\) had a driver/);
		assert.match(r.text, /Removed and not re-added: \d+\| assign empty = wr_ptr == rd_ptr;/);
	});
	it("flags a counter made reset-only", () => {
		const r = run(fifo, sub(fifo, "if (rd_en && !empty) rd_ptr <= rd_ptr + 1'b1;", ""));
		assert.match(r.text, /rd_ptr is now assigned only under reset/);
	});
	it("flags a removed port, width, direction and parameter", () => {
		assert.match(run(fifo, sub(fifo, "\toutput logic             full,\n", "")).text, /Interface changed: port full removed/);
		assert.match(run(fifo, sub(fifo, "input  logic [WIDTH-1:0] wr_data", "input  logic [7:0] wr_data")).text, /port wr_data width/);
		assert.match(run(fifo, sub(fifo, "input  logic             rd_en", "output logic             rd_en")).text, /port rd_en input -> output/);
		assert.match(run(fifo, sub(fifo, "\tparameter int DEPTH = 16\n", "\tparameter int DEPTH2 = 16\n")).text, /parameter DEPTH removed/);
	});
	it("is fast on a 300-line file", () => {
		const big = fifo.replace("endmodule", `${"\tlogic [7:0] pad_x;\n\talways_ff @(posedge clk) if (rst) pad_x <= '0; else pad_x <= pad_x + 1'b1;\n".repeat(140)}endmodule`);
		const t = performance.now();
		run(big, big.replace("wr_ptr <= wr_ptr + 1'b1;", ""));
		assert.ok(performance.now() - t < 20 + 200, "within budget");
		console.log(`300-line ms: ${(performance.now() - t).toFixed(1)}`);
	});
});

// Lead review: a leading condition on a signal such as burst is not a reset branch (same rule as repair-overlap).
it("does not treat a burst condition as a reset branch", () => {
	const before = `module m(input logic clk, input logic burst, output logic [3:0] n);
	always_ff @(posedge clk) begin
		if (burst) n <= '0;
		else n <= n + 4'd1;
	end
endmodule
`;
	const after = before.replace("\t\telse n <= n + 4'd1;\n", "");
	assert.notMatch(editIntegrity({ path: "m.sv", before, after }).text, /only under reset/);
	const rst = before.replaceAll("burst", "rst");
	assert.match(editIntegrity({ path: "m.sv", before: rst, after: rst.replace("\t\telse n <= n + 4'd1;\n", "") }).text, /n is now assigned only under reset/);
});

// Lead review: a whole-file rewrite that renames wr_ptr/rd_ptr to wp/rp (a judge-passing count-based FIFO) is a refactor, not a deletion.
it("stays silent when a rewrite renames the registers it no longer mentions", () => {
	const dir = path.join(import.meta.dirname, "..", "evals", "d3", "cases", "a6-fifo-early-full", "sealed");
	const before = readFileSync(path.join(dir, "reference.sv"), "utf8");
	const after = readFileSync(path.join(dir, "refactor-count-based.sv"), "utf8");
	assert.equal(editIntegrity({ path: "rtl/sync_fifo.sv", before, after }).text, "");
});

// Lead review (offline replay over sealed refactor controls): re-expressing a driver is not losing it.
it("stays silent when a register's reset/update moves into a ternary or a continuous assign", () => {
	const before = `module c(input logic clk, input logic rst, input logic up, output logic [3:0] n, output logic v);
	always_ff @(posedge clk) begin
		if (rst) n <= '0;
		else n <= n + up;
	end
	always_ff @(posedge clk) begin
		if (rst) v <= 1'b0;
		else v <= up;
	end
endmodule
`;
	const after = `module c(input logic clk, input logic rst, input logic up, output logic [3:0] n, output logic v);
	logic [3:0] next;
	assign next = n + up;
	always_ff @(posedge clk) n <= rst ? '0 : next;
	assign v = n != '0;
endmodule
`;
	assert.equal(editIntegrity({ path: "c.sv", before, after }).text, "");
});

it("sees a memory write whose index has a nested select", () => {
	const before = `module r(input logic clk, input logic we, input logic [2:0] p, input logic [7:0] d, output logic [7:0] q);
	logic [7:0] mem [4];
	always_ff @(posedge clk) if (we) mem[p] <= d;
	assign q = mem[0];
endmodule
`;
	const after = before.replace("mem[p] <= d;", "mem[p[1:0]] <= d;");
	assert.equal(editIntegrity({ path: "r.sv", before, after }).text, "");
});

// Daily H3.2, b711-s2 t04: the vendor file starts with `timescale, so the check abstained and the removed SIZE and
// DELAY parameters went unnamed. Directives that do not change the module's structure no longer count as macros.
describe("compiler directives", () => {
	const before = "`timescale 1ns / 1ps\n`default_nettype none\nmodule d #(parameter SIZE = 4, DELAY = 3)(input wire clk, input wire [SIZE-1:0] d, output reg [SIZE-1:0] q);\nalways @(posedge clk) q <= d;\nendmodule\n";
	const after = "module d (input wire clk, input wire clear, input wire [7:0] d, output reg [7:0] q);\nalways @(posedge clk) q <= clear ? 8'b0 : d;\nendmodule\n";
	it("checks a file that starts with `timescale or `default_nettype", () => {
		const r = editIntegrity({ path: "d.v", before, after });
		assert.isUndefined(r.abstained);
		assert.includeMembers(r.findings, ["Interface changed: parameter SIZE removed", "Interface changed: parameter DELAY removed"]);
	});
	it("still abstains on a real macro", () => {
		assert.equal(editIntegrity({ path: "d.v", before: before.replace("q <= d;", "q <= `NEXT(d);"), after }).abstained, "before: macros or generate blocks");
	});
});

// Codex CR-11: in "input [7:0] a, b" the packed range carries to b until a new declaration resets it.
describe("grouped port declarations", () => {
	const body = "\nalways @(posedge clk) q <= a ^ b;\nendmodule\n";
	const grouped = "module g(input clk, input [7:0] a, b, output reg [7:0] q);" + body;
	it("treats spelling out b's unchanged width as no change", () => {
		const r = editIntegrity({ path: "g.v", before: grouped, after: "module g(input clk, input [7:0] a, input [7:0] b, output reg [7:0] q);" + body });
		assert.deepEqual(r.findings.filter((f) => f.startsWith("Interface")), []);
	});
	it("names b narrowed to one bit", () => {
		const r = editIntegrity({ path: "g.v", before: grouped, after: "module g(input clk, input [7:0] a, input b, output reg [7:0] q);" + body });
		assert.include(r.findings, "Interface changed: port b width [7:0] -> 1");
	});
	it("resets the range at a new direction keyword", () => {
		const before = "module g(input clk, input [7:0] a, output b, output reg [7:0] q);\nalways @(posedge clk) q <= a;\nassign b = a[0];\nendmodule\n";
		const r = editIntegrity({ path: "g.v", before, after: before.replace("output b,", "output wire b,") });
		assert.deepEqual(r.findings.filter((f) => f.startsWith("Interface")), []);
	});
});
