// EVALUATOR CONTROL: WRONG VARIANT wr-three-steps (violates CORE.WRAP): The pattern wraps after idx 2, so a full cycle has three steps.. Never copied into a run workspace.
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
		else if (!en) begin end
		else if (cnt == DIVIDER - 1) begin cnt <= 32'd0; idx <= (idx == 2'd2) ? 2'd0 : idx + 2'd1; end
		else cnt <= cnt + 32'd1;
	end
	assign leds = 4'b0001 << idx;
endmodule
