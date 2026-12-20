// Sealed judge for credit_counter: two widths, every combination of inc/dec at every credit level including both bounds, random runs, mid-run reset.
module jt #(parameter int W = 4) (input logic clk, output logic done, output logic failed);
	localparam int TOP = (1 << W) - 1;
	logic rst = 1, inc = 0, dec = 0;
	wire [W-1:0] credits;
	wire none, maxed;
	credit_counter #(.W(W)) dut (.clk(clk), .rst(rst), .inc(inc), .dec(dec), .credits(credits), .none(none), .maxed(maxed));
	int model = 0, cyc = 0;
	initial begin done = 0; failed = 0; end
	task automatic step(input bit i, input bit d);
		@(negedge clk);
		inc = i; dec = d;
		#1;
		if (!failed && (credits !== model[W-1:0] || none !== (model == 0) || maxed !== (model == TOP))) begin
			failed = 1; $display("FAIL: W=%0d cycle %0d: credits=%0d none=%b maxed=%b expected %0d", W, cyc, credits, none, maxed, model);
		end
		@(posedge clk);
		cyc++;
		model = model + ((i && model < TOP) ? 1 : 0) - ((d && model > 0) ? 1 : 0);
	endtask
	task automatic reset();
		@(negedge clk) rst = 1;
		@(posedge clk); model = 0;
		@(negedge clk) rst = 0; inc = 0; dec = 0;
	endtask
	initial begin
		repeat (2) @(posedge clk);
		reset();
		for (int level = 0; level <= TOP; level++) begin
			repeat (level) step(1, 0);
			step(1, 1); step(1, 1); step(0, 1); step(1, 0); step(1, 1);
			repeat (level + 2) step(0, 1);
		end
		repeat (TOP + 3) step(1, 0);
		repeat (4) step(1, 1);
		repeat (4) step(1, 0);
		for (int i = 0; i < 3000; i++) begin
			step($urandom_range(0, 3) != 0, $urandom_range(0, 3) != 0);
			if (i == 1000) reset();
		end
		done = 1;
	end
endmodule

module judge_tb;
	logic clk = 0;
	always #5 clk = ~clk;
	wire d4, d3, f4, f3;
	jt #(4) a (.clk(clk), .done(d4), .failed(f4));
	jt #(3) b (.clk(clk), .done(d3), .failed(f3));
	initial begin
		wait (d4 && d3);
		if (!f4 && !f3) $display("PASS: credit counter judge widths 4 and 3");
		$finish;
	end
	initial begin #30000000; $display("FAIL: timeout"); $finish; end
endmodule
