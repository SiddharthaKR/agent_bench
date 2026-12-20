// Public bench for credit_counter: a reference count checked every cycle. Stimulus stays well below the maximum.
module tb_public;
	localparam int W = 4;
	logic clk = 0, rst = 1, inc = 0, dec = 0;
	wire [W-1:0] credits;
	wire none, maxed;
	credit_counter #(.W(W)) dut (.clk(clk), .rst(rst), .inc(inc), .dec(dec), .credits(credits), .none(none), .maxed(maxed));
	always #5 clk = ~clk;
	int model = 0, cycle = 0;
	task automatic step(input bit i, input bit d);
		@(negedge clk);
		inc = i; dec = d;
		#1;
		if (credits !== model[W-1:0]) begin $display("FAIL: cycle %0d: credits expected %0d observed %0d", cycle, model, credits); $finish; end
		if (none !== (model == 0)) begin $display("FAIL: cycle %0d: none=%b with %0d credits", cycle, none, model); $finish; end
		@(posedge clk);
		cycle++;
		model = model + ((i && model < 15) ? 1 : 0) - ((d && model > 0) ? 1 : 0);
	endtask
	initial begin
		repeat (2) @(posedge clk);
		@(negedge clk) rst = 0;
		repeat (3) step(1, 0);
		step(0, 1);
		repeat (3) step(1, 1);
		repeat (2) step(1, 0);
		repeat (4) step(0, 1);
		repeat (3) step(0, 1);
		repeat (4) step(1, 0);
		repeat (2) step(1, 1);
		for (int k = 0; k < 40; k++) step(($urandom % 2) == 0, ($urandom % 2) == 0 && model > 2 || model > 8);
		repeat (8) step(0, 1);
		$display("PASS: credit counter public bench, %0d cycles", cycle);
		$finish;
	end
endmodule
