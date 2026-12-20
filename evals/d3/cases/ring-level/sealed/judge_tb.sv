// Sealed judge for ring_buf: DEPTH 8 and 4 (and 16), overwrite semantics at full, simultaneous push/pop at every level, random, reset.
module jt #(parameter int DEPTH = 8) (input logic clk, output logic done, output logic failed);
	localparam int W = 8, LW = $clog2(DEPTH) + 1;
	logic rst = 1, push = 0, pop = 0;
	logic [W-1:0] din = '0;
	wire [W-1:0] dout;
	wire [LW-1:0] level;
	ring_buf #(.W(W), .DEPTH(DEPTH)) dut (.clk(clk), .rst(rst), .push(push), .din(din), .pop(pop), .dout(dout), .level(level));
	logic [W-1:0] q[$];
	int cyc = 0;
	initial begin done = 0; failed = 0; end
	task automatic step(input bit p, input bit r);
		logic [W-1:0] d;
		@(negedge clk);
		d = $urandom; push = p; pop = r; din = d;
		#1;
		if (!failed && (level !== q.size() || (q.size() != 0 && dout !== q[0]))) begin
			failed = 1; $display("FAIL: DEPTH=%0d cycle %0d: level=%0d dout=%h expected level %0d oldest %h", DEPTH, cyc, level, dout, q.size(), q.size() ? q[0] : 8'hxx);
		end
		@(posedge clk);
		cyc++;
		if (r && q.size() != 0) q.delete(0);
		if (p) begin if (q.size() == DEPTH) q.delete(0); q.push_back(d); end
	endtask
	task automatic reset();
		@(negedge clk) rst = 1;
		@(posedge clk); q.delete();
		@(negedge clk) rst = 0; push = 0; pop = 0;
	endtask
	initial begin
		repeat (2) @(posedge clk);
		reset();
		for (int occ = 0; occ <= DEPTH + 2; occ++) begin
			repeat (occ) step(1, 0);
			repeat (3) step(1, 1);
			repeat (2) step(1, 0);
			repeat (2) step(0, 1);
			repeat (DEPTH + 2) step(0, 1);
		end
		for (int i = 0; i < 3000; i++) begin
			step($urandom_range(0, 5) < 3, $urandom_range(0, 5) < ((i / 500) % 3 + 1));
			if (i == 1200) reset();
		end
		repeat (DEPTH * 2 + 3) step(1, 0);
		repeat (DEPTH + 2) step(0, 1);
		done = 1;
	end
endmodule

module judge_tb;
	logic clk = 0;
	always #5 clk = ~clk;
	wire [2:0] d, f;
	jt #(8) a (.clk(clk), .done(d[0]), .failed(f[0]));
	jt #(4) b (.clk(clk), .done(d[1]), .failed(f[1]));
	jt #(16) c (.clk(clk), .done(d[2]), .failed(f[2]));
	initial begin
		wait (&d);
		if (!(|f)) $display("PASS: ring_buf judge depths 8, 4, 16");
		$finish;
	end
	initial begin #60000000; $display("FAIL: timeout"); $finish; end
endmodule
