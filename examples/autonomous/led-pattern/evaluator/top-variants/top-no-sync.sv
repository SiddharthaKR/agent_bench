// WRONG VARIANT (reset_synchronizer): the reset switch drives rst directly, no synchronizer.
module kcu116_led_pattern (
	input  logic       clk_p,
	input  logic       clk_n,
	input  logic       reset_sw,
	output logic [3:0] leds
);
	logic clk;
	IBUFDS u_ibufds (.I(clk_p), .IB(clk_n), .O(clk));
	led_pattern #(.DIVIDER(150000000)) u_core (.clk(clk), .rst(reset_sw), .en(1'b1), .leds(leds));
endmodule
