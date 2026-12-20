import { expect, it } from "vitest";
import { repairOverlapHint } from "../src/factory/repair-overlap.ts";

// Renamed queue: counter, clock, reset, handshake and flags all differ from the public example.
const ring = `module ring_buf #(parameter int SLOTS = 12) (
  input  logic       sys_clk,
  input  logic       arst_n,
  input  logic       push,
  input  logic [7:0] wr_data,
  output logic       fifo_full,
  input  logic       pop,
  output logic [7:0] rd_data,
  output logic       fifo_empty
);
  logic [7:0] mem [0:SLOTS-1];
  logic [3:0] wp, rp;
  logic [4:0] level;
  always_ff @(posedge sys_clk or negedge arst_n) begin
    if (!arst_n) begin
      level <= '0;
      wp <= '0;
      rp <= '0;
    end else begin
      if (push && !fifo_full) begin
        mem[wp] <= wr_data;
        wp <= wp + 1'b1;
        level <= level + 1'b1;
      end
      if (pop && !fifo_empty) begin
        rp <= rp + 1'b1;
        level <= level - 1'b1;
      end
    end
  end
  assign rd_data = mem[rp];
  assign fifo_full = (level == SLOTS);
  assign fifo_empty = (level == 0);
endmodule`;

const marker = "AB_OVERLAP cycle=44 occupancy=9 clock=sys_clk write=push:1,fifo_full:0 read=pop:1,fifo_empty:0";
const failure = `cycle 51: fifo_full expected 0 observed 1 with 11 stored (capacity 12)\n${marker}`;

it("explains a lost update when both handshakes overlap at partial occupancy", () => {
	const hint = repairOverlapHint(ring, failure)!;
	expect(hint).toBeDefined();
	expect(hint.length).toBeLessThanOrEqual(310);
	expect(hint).toContain("cycle 44");
	expect(hint).toContain("level");
	expect(hint).toMatch(/\b23\b/);
	expect(hint).toMatch(/\b27\b/);
	expect(hint).toMatch(/later/i);
	expect(hint).toMatch(/simultaneous/i);
	// Evidence only: no patch, operators or configured constants.
	expect(hint).not.toMatch(/<=|\+|SLOTS|12|1'b1|level\s*[-+]/);
});

it("works for an unreset single-statement form with non-inverted readiness and Japanese comments", () => {
	const src = `module q2 (input logic aclk, input logic enq, output logic enq_ready, input logic deq, output logic deq_valid);
  logic [5:0] fill; // 充填数
  always @(posedge aclk) begin
    if (enq && enq_ready) fill <= fill + 6'd1;
    if (deq && deq_valid) fill <= fill - 6'd1; /* 読み出し */
  end
  assign enq_ready = fill != 6'd32;
  assign deq_valid = fill != 6'd0;
endmodule`;
	const f = "cycle 90: deq_valid expected 0 observed 1 with 0 stored (capacity 32)\nAB_OVERLAP cycle=17 occupancy=3 clock=aclk write=enq:1,enq_ready:1 read=deq:1,deq_valid:1";
	const hint = repairOverlapHint(src, f)!;
	expect(hint).toContain("fill");
	expect(hint).toContain("cycle 17");
	expect(hint).toMatch(/\b4\b.*\b5\b/);
	expect(hint).not.toMatch(/32|<=|\+/);
});

const syncReset = (name: string) => ring.replace("always_ff @(posedge sys_clk or negedge arst_n)", "always_ff @(posedge sys_clk)").replace("if (!arst_n)", `if (${name})`);

it.each(["rst", "reset", "srst", "rst_ni", "sys_reset"])("keeps conventional synchronous reset names (%s)", name => {
	expect(repairOverlapHint(syncReset(name), failure)).toContain("level");
});

it.each([
	["no marker", "cycle 51: fifo_full expected 0 observed 1 with 11 stored (capacity 12)"],
	["two markers", `${failure}\n${marker}`],
	["malformed marker", failure.replace("occupancy=9", "occupancy=nine")],
	["marker before mismatch line", `${marker}\ncycle 51: fifo_full expected 0 observed 1 with 11 stored (capacity 12)`],
	["overlap after mismatch", failure.replace("cycle=44", "cycle=60")],
	["overlap at mismatch cycle", failure.replace("cycle=44", "cycle=51")],
	["empty occupancy", failure.replace("occupancy=9", "occupancy=0")],
	["full occupancy", failure.replace("occupancy=9", "occupancy=12")],
	["write not offered", failure.replace("push:1", "push:0")],
	["write refused", failure.replace("fifo_full:0", "fifo_full:1")],
	["read refused", failure.replace("fifo_empty:0", "fifo_empty:1")],
	["other clock", failure.replace("clock=sys_clk", "clock=other_clk")],
	["unobserved pair name", failure.replace("pop:1", "rd_go:1")],
	["timeout", `${failure}\ntimed out`],
	["inconclusive", failure.replace("cycle 51:", "inconclusive cycle 51:")],
	["equal values", failure.replace("observed 1", "observed 0")],
	["unrelated signal", failure.replace("fifo_full expected 0 observed 1", "rd_data expected 00000011 observed 00000010")],
	["no capacity", failure.replace(" (capacity 12)", "")],
])("withholds a hint without authentic overlap evidence (%s)", (_, f) => {
	expect(repairOverlapHint(ring, f)).toBeUndefined();
});

it.each([
	["else-if", ring.replace("      end\n      if (pop", "      end else if (pop")],
	["mutually exclusive gate", ring.replace("if (pop && !fifo_empty)", "if (pop && !fifo_empty && !push)")],
	["unobserved gate", ring.replace("if (push && !fifo_full)", "if (push && !fifo_full && en_q)")],
	["nested guard", ring.replace("if (push && !fifo_full) begin", "if (push) begin if (!fifo_full) level <= level + 1'b1;").replace("        level <= level + 1'b1;\n      end\n      if (pop", "      end\n      if (pop")],
	["blocking assignment", ring.replace("level <= level - 1'b1", "level = level - 1'b1")],
	["macro", "`define STEP 1\n" + ring],
	["counter written elsewhere", ring.replace("  assign rd_data", "  always_ff @(posedge sys_clk) if (pop) level <= '0;\n  assign rd_data")],
	["second module", ring + "\nmodule other; endmodule"],
	["indexed counter", ring.replaceAll("level <= level", "level[0] <= level")],
	["single combined update", ring.replace("        level <= level + 1'b1;\n", "").replace("        level <= level - 1'b1;\n", "        level <= level + push - pop;\n")],
	["case statement", ring.replace("      if (pop && !fifo_empty) begin", "      case (pop) default: ; endcase\n      if (pop && !fifo_empty) begin")],
	["non-adjacent ifs", ring.replace("      if (pop && !fifo_empty) begin", "      rp <= rp;\n      if (pop && !fifo_empty) begin")],
	["flag not from counter", ring.replace("assign fifo_full = (level == SLOTS);", "assign fifo_full = wp == rp;")],
	["unobserved burst gate as reset", syncReset("burst")],
	["unobserved thirst gate as reset", syncReset("thirst")],
	["gated clock edge", ring.replace("@(posedge sys_clk or", "@(posedge sys_clk iff en or")],
	["extra edge in sensitivity", ring.replace("@(posedge sys_clk or negedge arst_n)", "@(posedge sys_clk or negedge arst_n or posedge kick)")],
	["async reset differs from reset branch", ring.replace("if (!arst_n)", "if (!rst_b)")],
	["async reset polarity mismatch", ring.replace("if (!arst_n)", "if (arst_n)")],
	["blocking guard write before the ifs", ring.replace("      if (push && !fifo_full) begin", "      fifo_full = 1'b0;\n      if (push && !fifo_full) begin")],
	["blocking counter write before the ifs", ring.replace("      if (push && !fifo_full) begin", "      level = level;\n      if (push && !fifo_full) begin")],
])("skips unsupported or ambiguous sources (%s)", (_, src) => {
	expect(repairOverlapHint(src, failure)).toBeUndefined();
});
