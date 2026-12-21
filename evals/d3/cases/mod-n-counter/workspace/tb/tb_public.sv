// Public bench for modn_counter with N = 10: checks cnt every cycle and the wrap pulse while counting.
module tb_public;
	localparam int N = 10, W = 4;
	logic clk = 0, rst = 1, en = 0;
	wire [W-1:0] cnt;
	wire wrap;
	modn_counter #(.N(N), .W(W)) dut (.clk(clk), .rst(rst), .en(en), .cnt(cnt), .wrap(wrap));
	always #5 clk = ~clk;
	int model = 0, cycle = 0, wraps = 0;
	task automatic step(input bit e);
		@(negedge clk);
		en = e;
		#1;
		if (cnt !== model[W-1:0]) begin $display("FAIL: cycle %0d: cnt expected %0d observed %0d", cycle, model, cnt); $finish; end
		if (e && wrap !== (model == N - 1)) begin $display("FAIL: cycle %0d: wrap=%b with cnt %0d", cycle, wrap, model); $finish; end
		@(posedge clk);
		cycle++;
		if (e) begin if (model == N - 1) begin model = 0; wraps++; end else model++; end
	endtask
	initial begin
		repeat (2) @(posedge clk);
		@(negedge clk) rst = 0;
		repeat (N * 3 + 2) step(1);
		repeat (3) step(0);
		repeat (N + 4) step(1);
		for (int i = 0; i < 100; i++) step($urandom % 4 != 0);
		if (wraps < 4) begin $display("INCONCLUSIVE: only %0d wraps", wraps); $finish; end
		$display("PASS: modn counter public bench, %0d wraps", wraps);
		$finish;
	end
endmodule
