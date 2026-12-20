// Sealed judge for sat_updown: W = 6 and 4, every delta at levels near both bounds, up/down/both/neither, random runs, reset.
module jt #(parameter int W = 6) (input logic clk, output logic done, output logic failed);
	localparam int TOP = (1 << W) - 1;
	logic rst = 1, up = 0, down = 0;
	logic [2:0] delta = 0;
	wire [W-1:0] count;
	sat_updown #(.W(W)) dut (.clk(clk), .rst(rst), .up(up), .down(down), .delta(delta), .count(count));
	int model = 0, cyc = 0;
	initial begin done = 0; failed = 0; end
	task automatic step(input bit u, input bit d, input logic [2:0] k);
		@(negedge clk);
		up = u; down = d; delta = k;
		#1;
		if (!failed && count !== model[W-1:0]) begin failed = 1; $display("FAIL: W=%0d cycle %0d: count %0d expected %0d", W, cyc, count, model); end
		@(posedge clk);
		cyc++;
		if (u && !d) model = (model + int'(k) > TOP) ? TOP : model + int'(k);
		else if (d && !u) model = (model - int'(k) < 0) ? 0 : model - int'(k);
	endtask
	initial begin
		repeat (2) @(posedge clk);
		@(negedge clk) rst = 0;
		for (int k = 0; k < 8; k++) begin
			repeat (TOP / 4 + 2) step(1, 0, 7);
			step(1, 0, k[2:0]); step(1, 1, k[2:0]); step(0, 0, k[2:0]);
			repeat (TOP / 4 + 3) step(0, 1, 7);
			step(0, 1, k[2:0]); step(1, 1, k[2:0]);
		end
		for (int i = 0; i < 4000; i++) begin
			step($urandom_range(0, 5) < 3, $urandom_range(0, 5) < 3, $urandom_range(0, 7));
			if (i == 1500) begin
				@(negedge clk) rst = 1;
				@(posedge clk); model = 0;
				@(negedge clk) begin rst = 0; up = 0; down = 0; end
			end
		end
		done = 1;
	end
endmodule

module judge_tb;
	logic clk = 0;
	always #5 clk = ~clk;
	wire d6, d4, f6, f4;
	jt #(6) a (.clk(clk), .done(d6), .failed(f6));
	jt #(4) b (.clk(clk), .done(d4), .failed(f4));
	initial begin
		wait (d6 && d4);
		if (!f6 && !f4) $display("PASS: sat_updown judge widths 6 and 4");
		$finish;
	end
	initial begin #60000000; $display("FAIL: timeout"); $finish; end
endmodule
