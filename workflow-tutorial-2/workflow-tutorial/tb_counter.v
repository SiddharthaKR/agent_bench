`timescale 1ns/1ps
// Testbench for the tutorial counter. Prints "FAIL ..." for each wrong value and "PASS" at the end if all are right.
module tb_counter;
	reg clk = 0, rst = 1, en = 0;
	wire [7:0] q;
	integer errors = 0;
	integer i;
	counter dut (.clk(clk), .rst(rst), .en(en), .q(q));
	always #5 clk = ~clk;
	task check(input [7:0] expected);
		if (q !== expected) begin
			$display("FAIL at %0t: q=%0d, expected %0d", $time, q, expected);
			errors = errors + 1;
		end
	endtask
	initial begin
		@(posedge clk); #1 check(0);            // reset holds q at 0
		rst = 0; en = 1;
		for (i = 1; i <= 3; i = i + 1) begin @(posedge clk); #1 check(i); end
		en = 0; @(posedge clk); #1 check(3);    // enable low: hold
		en = 1;
		for (i = 4; i <= 256; i = i + 1) begin @(posedge clk); #1 check(i % 256); end  // wraps 255 -> 0
		rst = 1; @(posedge clk); #1 check(0);   // synchronous reset
		if (errors == 0) $display("PASS");
		$finish;
	end
endmodule
