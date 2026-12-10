// WRONG VARIANT (divider_rate): DIVIDER 100000000 gives a step every 0.333 s at 3.333 ns, not 0.5 s.
module kcu116_led_pattern (
	input  logic       clk_p,
	input  logic       clk_n,
	input  logic       reset_sw,
	output logic [3:0] leds
);
	logic clk, rst;
	IBUFDS u_ibufds (.I(clk_p), .IB(clk_n), .O(clk));
	reset_sync u_sync (.clk(clk), .arst_in(reset_sw), .rst_out(rst));
	led_pattern #(.DIVIDER(100000000)) u_core (.clk(clk), .rst(rst), .en(1'b1), .leds(leds));
endmodule
