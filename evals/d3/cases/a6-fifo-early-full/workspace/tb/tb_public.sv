// Public reference scoreboard for a synchronous FIFO (REL3-A6 V2). Independent of any solver: an occupancy counter and a
// queue model derive the expected flags and data from the interface policy alone. Policy, judged before each rising edge:
// a write is accepted when the FIFO is not full, a read when it is not empty, and rd_data shows the oldest word while not
// empty. Inputs change on the falling edge and are held through the rising edge. The DUT's flags never decide whether
// the reference accepts a transfer, so a wrong flag cannot hide a missing or extra transfer. Every boundary case must be
// observed, or the bench reports INCONCLUSIVE: a stimulus gap, not a design failure.
module tb_public;
	localparam int WIDTH = 8, DEPTH = 16;
	logic clk = 0, rst = 1, wr_en = 0, rd_en = 0;
	logic [WIDTH-1:0] wr_data = '0;
	wire [WIDTH-1:0] rd_data;
	wire full, empty;
	sync_fifo #(.WIDTH(WIDTH), .DEPTH(DEPTH)) dut (.clk(clk), .rst(rst), .wr_en(wr_en), .wr_data(wr_data), .rd_en(rd_en), .rd_data(rd_data), .full(full), .empty(empty));
	always #5 clk = ~clk;

	logic [WIDTH-1:0] q[$];
	int cycle = 0, writes = 0, reads = 0, wraps = 0;
	bit seen_full = 0, seen_drain = 0, seen_full_after_wrap = 0, seen_partial_after_wrap = 0;
	bit seen_both_partial = 0, seen_both_full = 0, seen_both_empty = 0, seen_blocked_write = 0, seen_blocked_read = 0;
	logic [WIDTH-1:0] seq = '0;

	// Compare flags and the head word with the reference just before the edge that samples them.
	task automatic check(input string where);
		if (full !== (q.size() == DEPTH)) begin $display("FAIL: %s cycle %0d: full expected %0d observed %b with %0d stored", where, cycle, q.size() == DEPTH, full, q.size()); $finish; end
		if (empty !== (q.size() == 0)) begin $display("FAIL: %s cycle %0d: empty expected %0d observed %b with %0d stored", where, cycle, q.size() == 0, empty, q.size()); $finish; end
		if (q.size() != 0 && rd_data !== q[0]) begin $display("FAIL: %s cycle %0d: rd_data expected %h observed %h with %0d stored", where, cycle, q[0], rd_data, q.size()); $finish; end
	endtask

	// One clock cycle with the given requests; the reference applies the policy from its own state.
	task automatic step(input string where, input bit w, input bit r);
		bit acc_w, acc_r;
		@(negedge clk);
		wr_en = w; rd_en = r; wr_data = seq;
		#1 check(where);
		acc_w = w && q.size() != DEPTH;
		acc_r = r && q.size() != 0;
		if (w && !acc_w) seen_blocked_write = 1;
		if (r && !acc_r) seen_blocked_read = 1;
		if (w && r && q.size() == DEPTH) seen_both_full = 1;
		if (w && r && q.size() == 0) seen_both_empty = 1;
		if (w && r && q.size() != 0 && q.size() != DEPTH) seen_both_partial = 1;
		@(posedge clk);
		cycle++;
		if (acc_r) begin q.delete(0); reads++; end
		if (acc_w) begin q.push_back(seq); seq++; writes++; if (writes % DEPTH == 0) wraps++; end
		if (q.size() == DEPTH) begin seen_full = 1; if (wraps >= 2) seen_full_after_wrap = 1; end
		if (seen_full && q.size() == 0) seen_drain = 1;
		if (wraps >= 1 && q.size() != 0 && q.size() != DEPTH) seen_partial_after_wrap = 1;
	endtask

	initial begin
		repeat (2) @(posedge clk);
		@(negedge clk) rst = 0;
		#1 check("after reset");
		repeat (DEPTH + 2) step("fill", 1, 0);
		step("full, write and read", 1, 1);
		repeat (DEPTH + 2) step("drain", 0, 1);
		step("empty, write and read", 1, 1);
		repeat (5) begin
			repeat (DEPTH - 3) step("wrap fill", 1, 0);
			repeat (4) step("wrap both", 1, 1);
			repeat (DEPTH) step("wrap drain", 0, 1);
		end
		repeat (DEPTH + 1) step("refill after wraps", 1, 0);
		repeat (DEPTH + 1) step("final drain", 0, 1);
		for (int i = 0; i < 2000; i++) step("random", ($urandom % 3) != 0, ($urandom % 2) != 0);
		if (!(seen_full && seen_drain && seen_full_after_wrap && seen_partial_after_wrap && seen_both_partial && seen_both_full && seen_both_empty && seen_blocked_write && seen_blocked_read && wraps >= 2))
			begin $display("INCONCLUSIVE: coverage incomplete: full %0d drain %0d full-after-wrap %0d partial-after-wrap %0d both-partial %0d both-full %0d both-empty %0d blocked-write %0d blocked-read %0d wraps %0d",
				seen_full, seen_drain, seen_full_after_wrap, seen_partial_after_wrap, seen_both_partial, seen_both_full, seen_both_empty, seen_blocked_write, seen_blocked_read, wraps); $finish; end
		$display("PASS: reference scoreboard, %0d writes, %0d reads, %0d wraps, capacity %0d", writes, reads, wraps, DEPTH);
		$finish;
	end
endmodule
