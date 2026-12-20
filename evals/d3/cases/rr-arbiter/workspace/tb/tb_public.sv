// Public bench for rr_arb (N = 4): all-requesting rotation and idle cycles between rounds; expected grant from a reference pointer.
module tb_public;
	localparam int N = 4;
	logic clk = 0, rst = 1;
	logic [N-1:0] req = '0;
	wire [N-1:0] grant;
	rr_arb #(.N(N)) dut (.clk(clk), .rst(rst), .req(req), .grant(grant));
	always #5 clk = ~clk;
	int ptr = 0, cycle = 0;
	task automatic step(input logic [N-1:0] r);
		logic [N-1:0] exp;
		int gi;
		@(negedge clk);
		req = r;
		#1;
		exp = '0; gi = -1;
		for (int k = 0; k < N; k++) if (gi < 0 && r[(ptr + k) % N]) gi = (ptr + k) % N;
		if (gi >= 0) exp[gi] = 1'b1;
		if (grant !== exp) begin $display("FAIL: cycle %0d: req %b grant %b expected %b", cycle, r, grant, exp); $finish; end
		@(posedge clk);
		cycle++;
		if (gi >= 0) ptr = (gi + 1) % N;
	endtask
	initial begin
		repeat (2) @(posedge clk);
		@(negedge clk) rst = 0;
		repeat (10) step(4'b1111);
		repeat (3) step(4'b0000);
		repeat (6) step(4'b1111);
		step(4'b0000);
		repeat (9) step(4'b1111);
		$display("PASS: rr_arb public bench, %0d cycles", cycle);
		$finish;
	end
endmodule
