// Sealed judge for data_pipe: model with stalls (en low), random valid/last, reset with beats in flight; valid, data and last must never be unknown on a valid beat.
module judge_tb;
	logic clk = 0, rst = 1, en = 1, in_valid = 0, in_last = 0;
	logic [7:0] in_data = '0;
	wire out_valid, out_last;
	wire [7:0] out_data;
	data_pipe dut (.clk(clk), .rst(rst), .en(en), .in_valid(in_valid), .in_data(in_data), .in_last(in_last), .out_valid(out_valid), .out_data(out_data), .out_last(out_last));
	always #5 clk = ~clk;
	bit failed = 0;
	bit mv [2]; bit ml [2]; logic [7:0] md [2];
	int cyc = 0, beats = 0, stalls = 0;
	task automatic fail(input string m);
		if (!failed) begin failed = 1; $display("FAIL: cycle %0d: %s", cyc, m); end
	endtask
	task automatic step(input bit r, input bit e, input bit v, input bit l, input logic [7:0] d);
		@(negedge clk);
		rst = r; en = e; in_valid = v; in_last = l; in_data = d;
		@(posedge clk);
		cyc++;
		if (r) begin mv[0] = 0; mv[1] = 0; end
		else if (e) begin
			mv[1] = mv[0]; ml[1] = ml[0]; md[1] = md[0];
			mv[0] = v; ml[0] = l; md[0] = d + 8'd3;
		end else stalls++;
		#1;
		if (out_valid !== mv[1]) fail($sformatf("out_valid %b expected %b (en=%b rst=%b)", out_valid, mv[1], e, r));
		else if (mv[1]) begin
			beats++;
			if (out_data !== md[1]) fail($sformatf("out_data %h expected %h", out_data, md[1]));
			if (out_last !== ml[1]) fail($sformatf("out_last %b expected %b", out_last, ml[1]));
		end
	endtask
	initial begin
		mv[0] = 0; mv[1] = 0; ml[0] = 0; ml[1] = 0; md[0] = 0; md[1] = 0;
		step(1, 1, 0, 0, 0); step(1, 1, 0, 0, 0);
		for (int i = 0; i < 4000; i++) begin
			step(i % 997 == 996, $urandom % 4 != 0, $urandom % 3 != 0, $urandom % 4 == 0, $urandom);
		end
		repeat (4) step(0, 1, 0, 0, 0);
		if (!failed && (beats < 500 || stalls < 200)) fail($sformatf("INCONCLUSIVE beats %0d stalls %0d", beats, stalls));
		if (!failed) $display("PASS: data_pipe judge, %0d beats %0d stalled cycles", beats, stalls);
		$finish;
	end
	initial begin #60000000; $display("FAIL: timeout"); $finish; end
endmodule
