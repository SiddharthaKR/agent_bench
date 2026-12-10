// EVALUATOR CONTROL: WRONG VARIANT eh-step-ignores-en (violates CORE.ENABLE-HOLD): The pattern still advances on the last count even when en is low.. Never copied into a run workspace.
module led_pattern #(parameter int DIVIDER = 4) (
	input  logic       clk,
	input  logic       rst,
	input  logic       en,
	output logic [3:0] leds
);
	logic [1:0]  idx = 2'd0;
	logic [31:0] cnt = 32'd0;
	always_ff @(posedge clk) begin
		if (rst) begin idx <= 2'd0; cnt <= 32'd0; end
		else if (!en) begin if (cnt == DIVIDER - 1) begin cnt <= 32'd0; idx <= idx + 2'd1; end end
		else if (cnt == DIVIDER - 1) begin cnt <= 32'd0; idx <= idx + 2'd1; end
		else cnt <= cnt + 32'd1;
	end
	assign leds = 4'b0001 << idx;
endmodule
