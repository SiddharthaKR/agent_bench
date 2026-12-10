// EVALUATOR CONTROL (scripted): known-good board top written from SPEC.md. Never copied into a run workspace by the harness.
module kcu116_led_pattern (
	input  logic       clk_p,
	input  logic       clk_n,
	input  logic       reset_sw,
	output logic [3:0] leds
);
	logic clk, rst;
	IBUFDS u_ibufds (.I(clk_p), .IB(clk_n), .O(clk));
	reset_sync u_sync (.clk(clk), .arst_in(reset_sw), .rst_out(rst));
	led_pattern #(.DIVIDER(150000000)) u_core (.clk(clk), .rst(rst), .en(1'b1), .leds(leds));
endmodule
