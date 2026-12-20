// Sealed judge for modn_counter: N = 10, 5 and 13, wrap checked every cycle (also with en low), reset mid-count.
module jt #(parameter int N = 10, parameter int W = 4) (input logic clk, output logic done, output logic failed);
	logic rst = 1, en = 0;
	wire [W-1:0] cnt;
	wire wrap;
	modn_counter #(.N(N), .W(W)) dut (.clk(clk), .rst(rst), .en(en), .cnt(cnt), .wrap(wrap));
	int model = 0, cyc = 0, wraps = 0;
	initial begin done = 0; failed = 0; end
	task automatic step(input bit e);
		@(negedge clk);
		en = e;
		#1;
		if (!failed && (cnt !== model[W-1:0] || wrap !== (e && model == N - 1))) begin
			failed = 1; $display("FAIL: N=%0d cycle %0d: cnt=%0d wrap=%b en=%b expected cnt %0d", N, cyc, cnt, wrap, e, model);
		end
		@(posedge clk);
		cyc++;
		if (e) begin if (model == N - 1) begin model = 0; wraps++; end else model++; end
	endtask
	initial begin
		repeat (2) @(posedge clk);
		@(negedge clk) rst = 0;
		repeat (N * 4) step(1);
		repeat (N + 3) step(0);
		for (int i = 0; i < 2500; i++) begin
			step($urandom_range(0, 2) != 0);
			if (i == 700) begin
				@(negedge clk) rst = 1;
				@(posedge clk); model = 0;
				@(negedge clk) rst = 0; en = 0;
			end
		end
		repeat (N) step(1);
		if (!failed && wraps < 6) begin failed = 1; $display("INCONCLUSIVE: N=%0d only %0d wraps", N, wraps); end
		done = 1;
	end
endmodule

module judge_tb;
	logic clk = 0;
	always #5 clk = ~clk;
	wire [2:0] d, f;
	jt #(10, 4) a (.clk(clk), .done(d[0]), .failed(f[0]));
	jt #(5, 3) b (.clk(clk), .done(d[1]), .failed(f[1]));
	jt #(13, 4) c (.clk(clk), .done(d[2]), .failed(f[2]));
	initial begin
		wait (&d);
		if (!(|f)) $display("PASS: modn counter judge N=10,5,13");
		$finish;
	end
	initial begin #30000000; $display("FAIL: timeout"); $finish; end
endmodule
