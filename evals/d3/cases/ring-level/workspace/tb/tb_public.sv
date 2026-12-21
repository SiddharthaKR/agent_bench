// Public bench for ring_buf (DEPTH 8): fills, drains and mixes push/pop below capacity, comparing level and the oldest sample.
module tb_public;
	localparam int W = 8, DEPTH = 8;
	logic clk = 0, rst = 1, push = 0, pop = 0;
	logic [W-1:0] din = '0;
	wire [W-1:0] dout;
	wire [3:0] level;
	ring_buf #(.W(W), .DEPTH(DEPTH)) dut (.clk(clk), .rst(rst), .push(push), .din(din), .pop(pop), .dout(dout), .level(level));
	always #5 clk = ~clk;
	logic [W-1:0] q[$];
	int cycle = 0;
	task automatic step(input bit p, input bit r);
		logic [W-1:0] d;
		@(negedge clk);
		d = $urandom; push = p; pop = r; din = d;
		#1;
		if (level !== q.size()) begin $display("FAIL: cycle %0d: level expected %0d observed %0d", cycle, q.size(), level); $finish; end
		if (q.size() != 0 && dout !== q[0]) begin $display("FAIL: cycle %0d: dout expected %h observed %h", cycle, q[0], dout); $finish; end
		@(posedge clk);
		cycle++;
		if (r && q.size() != 0) q.delete(0);
		if (p) begin if (q.size() == DEPTH) q.delete(0); q.push_back(d); end
	endtask
	initial begin
		repeat (2) @(posedge clk);
		@(negedge clk) rst = 0;
		repeat (DEPTH) step(1, 0);
		repeat (DEPTH + 1) step(0, 1);
		repeat (5) step(1, 0);
		repeat (6) step(1, 1);
		repeat (3) step(0, 1);
		repeat (DEPTH - 2) step(1, 0);
		repeat (4) step(0, 1);
		repeat (4) step(1, 0);
		repeat (DEPTH) step(0, 1);
		$display("PASS: ring_buf public bench, %0d cycles", cycle);
		$finish;
	end
endmodule
