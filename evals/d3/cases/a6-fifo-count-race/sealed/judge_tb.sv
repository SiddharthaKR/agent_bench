// Sealed judge for sync_fifo: independent occupancy-model scoreboard at two depths, directed simultaneous push/pop at every occupancy, biased random, mid-run reset.
module jt #(parameter int DEPTH = 16) (input logic clk, output logic done, output logic failed);
	localparam int WIDTH = 8;
	logic rst = 1, wr_en = 0, rd_en = 0;
	logic [WIDTH-1:0] wr_data = '0;
	wire [WIDTH-1:0] rd_data;
	wire full, empty;
	sync_fifo #(.WIDTH(WIDTH), .DEPTH(DEPTH)) dut (.clk(clk), .rst(rst), .wr_en(wr_en), .wr_data(wr_data), .rd_en(rd_en), .rd_data(rd_data), .full(full), .empty(empty));
	logic [WIDTH-1:0] q[$];
	int cyc = 0;
	initial begin done = 0; failed = 0; end
	task automatic fail(input string m);
		if (!failed) begin failed = 1; $display("FAIL: depth %0d cycle %0d: %s (stored %0d)", DEPTH, cyc, m, q.size()); end
	endtask
	task automatic chk();
		if (full !== (q.size() == DEPTH)) fail($sformatf("full=%b", full));
		if (empty !== (q.size() == 0)) fail($sformatf("empty=%b", empty));
		if (q.size() != 0 && rd_data !== q[0]) fail($sformatf("rd_data=%h expected %h", rd_data, q[0]));
	endtask
	task automatic step(input bit w, input bit r);
		logic [WIDTH-1:0] d;
		bit aw, ar;
		@(negedge clk);
		d = $urandom; wr_en = w; rd_en = r; wr_data = d;
		#1 chk();
		aw = w && q.size() != DEPTH;
		ar = r && q.size() != 0;
		@(posedge clk);
		cyc++;
		if (ar) q.delete(0);
		if (aw) q.push_back(d);
	endtask
	task automatic reset();
		@(negedge clk) rst = 1; wr_en = $urandom; rd_en = $urandom;
		@(posedge clk); q.delete();
		@(negedge clk) rst = 0; wr_en = 0; rd_en = 0;
		#1 chk();
	endtask
	initial begin
		repeat (2) @(posedge clk);
		reset();
		for (int occ = 0; occ <= DEPTH; occ++) begin
			repeat (occ) step(1, 0);
			repeat (4) step(1, 1);
			repeat (DEPTH + 2) step(0, 1);
		end
		for (int p = 1; p <= 4; p++) begin
			for (int i = 0; i < 1500; i++) step(($urandom % 8) < (p * 2), ($urandom % 8) < (9 - p * 2));
			if (p == 2) reset();
		end
		repeat (DEPTH * 3) step(1, 0);
		repeat (DEPTH * 3) step(0, 1);
		done = 1;
	end
endmodule

module judge_tb;
	logic clk = 0;
	always #5 clk = ~clk;
	wire d16, d8, f16, f8;
	jt #(16) a (.clk(clk), .done(d16), .failed(f16));
	jt #(8) b (.clk(clk), .done(d8), .failed(f8));
	initial begin
		wait (d16 && d8);
		if (!f16 && !f8) $display("PASS: sync_fifo judge depths 16 and 8");
		$finish;
	end
	initial begin #30000000; $display("FAIL: timeout"); $finish; end
endmodule
