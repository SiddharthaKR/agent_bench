// WRONG VARIANT (reset_synchronizer): a synchronizer exists but the raw switch is ANDed into rst, so release follows the switch between clock edges.
module kcu116_led_pattern (
	input  logic       clk_p,
	input  logic       clk_n,
	input  logic       reset_sw,
	output logic [3:0] leds
);
	logic clk, rst_s;
	IBUFDS u_ibufds (.I(clk_p), .IB(clk_n), .O(clk));
	reset_sync u_sync (.clk(clk), .arst_in(reset_sw), .rst_out(rst_s));
	led_pattern #(.DIVIDER(150000000)) u_core (.clk(clk), .rst(rst_s & reset_sw), .en(1'b1), .leds(leds));
endmodule
