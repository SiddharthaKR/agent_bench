// Public bench for sat_updown (W = 6): counts up past the maximum and down to zero with small steps.
module tb_public;
	localparam int W = 6, TOP = 63;
	logic clk = 0, rst = 1, up = 0, down = 0;
	logic [2:0] delta = 0;
	wire [W-1:0] count;
	sat_updown #(.W(W)) dut (.clk(clk), .rst(rst), .up(up), .down(down), .delta(delta), .count(count));
	always #5 clk = ~clk;
	int model = 0, cycle = 0;
	task automatic step(input bit u, input bit d, input logic [2:0] k);
		@(negedge clk);
		up = u; down = d; delta = k;
		#1;
		if (count !== model[W-1:0]) begin $display("FAIL: cycle %0d: count expected %0d observed %0d", cycle, model, count); $finish; end
		@(posedge clk);
		cycle++;
		if (u && !d) model = (model + int'(k) > TOP) ? TOP : model + int'(k);
		else if (d && !u) model = (model - int'(k) < 0) ? 0 : model - int'(k);
	endtask
	initial begin
		repeat (2) @(posedge clk);
		@(negedge clk) rst = 0;
		repeat (10) step(1, 0, 7);
		repeat (6) step(1, 0, 3);
		repeat (4) step(0, 0, 5);
		repeat (70) step(0, 1, 1);
		repeat (5) step(1, 0, 2);
		repeat (4) step(0, 1, 1);
		repeat (3) step(0, 1, 1);
		for (int i = 0; i < 40; i++) step(1, 0, $urandom_range(1, 7));
		$display("PASS: sat_updown public bench, %0d cycles", cycle);
		$finish;
	end
endmodule
