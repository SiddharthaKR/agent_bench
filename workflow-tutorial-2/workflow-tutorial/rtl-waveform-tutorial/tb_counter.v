`timescale 1ns/1ps
module tb_counter;
	reg clk = 0;
	reg rst = 1;
	reg en = 0;
	wire [3:0] q;

	counter dut (.clk(clk), .rst(rst), .en(en), .q(q));
	always #5 clk = ~clk;

	initial begin
		$dumpfile("counter.vcd");
		$dumpvars(0, tb_counter);
		repeat (2) @(posedge clk);
		#1 rst = 0;
		en = 1;
		repeat (8) @(posedge clk);
		#1 en = 0;
		repeat (2) @(posedge clk);
		#1 $finish;
	end
endmodule
