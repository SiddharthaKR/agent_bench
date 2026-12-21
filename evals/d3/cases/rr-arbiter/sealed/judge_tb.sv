// Sealed judge for rr_arb: N = 4, 3 and 5, random request patterns of varied density, grant checked against an independent pointer model, reset mid-run.
module jt #(parameter int N = 4) (input logic clk, output logic done, output logic failed);
	logic rst = 1;
	logic [N-1:0] req = '0;
	wire [N-1:0] grant;
	rr_arb #(.N(N)) dut (.clk(clk), .rst(rst), .req(req), .grant(grant));
	int ptr = 0, cyc = 0;
	int served [N];
	initial begin done = 0; failed = 0; end
	task automatic step(input logic [N-1:0] r);
		logic [N-1:0] exp;
		int gi;
		@(negedge clk);
		req = r;
		#1;
		exp = '0; gi = -1;
		for (int k = 0; k < N; k++) if (gi < 0 && r[(ptr + k) % N]) gi = (ptr + k) % N;
		if (gi >= 0) exp[gi] = 1'b1;
		if (!failed && grant !== exp) begin failed = 1; $display("FAIL: N=%0d cycle %0d: req %b grant %b expected %b", N, cyc, r, grant, exp); end
		@(posedge clk);
		cyc++;
		if (gi >= 0) begin ptr = (gi + 1) % N; served[gi]++; end
	endtask
	initial begin
		for (int i = 0; i < N; i++) served[i] = 0;
		repeat (2) @(posedge clk);
		@(negedge clk) rst = 0;
		repeat (3 * N + 1) step('1);
		for (int t = 0; t < 2500; t++) begin
			logic [N-1:0] r;
			r = $urandom;
			if (t % 3 == 0) r = r & $urandom;
			if (t % 7 == 0) r = '0;
			step(r);
			if (t == 900) begin
				@(negedge clk) rst = 1;
				@(posedge clk); ptr = 0;
				@(negedge clk) rst = 0;
			end
		end
		for (int i = 0; i < N; i++) if (!failed && served[i] < 50) begin failed = 1; $display("FAIL: N=%0d requester %0d starved (%0d grants)", N, i, served[i]); end
		done = 1;
	end
endmodule

module judge_tb;
	logic clk = 0;
	always #5 clk = ~clk;
	wire [2:0] d, f;
	jt #(4) a (.clk(clk), .done(d[0]), .failed(f[0]));
	jt #(3) b (.clk(clk), .done(d[1]), .failed(f[1]));
	jt #(5) c (.clk(clk), .done(d[2]), .failed(f[2]));
	initial begin
		wait (&d);
		if (!(|f)) $display("PASS: rr_arb judge N=4,3,5");
		$finish;
	end
	initial begin #60000000; $display("FAIL: timeout"); $finish; end
endmodule
