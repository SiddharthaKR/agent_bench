module sat_updown #(
	parameter int W = 6
) (
	input  logic         clk,
	input  logic         rst,
	input  logic         up,
	input  logic         down,
	input  logic [2:0]   delta,
	output logic [W-1:0] count
);
	logic signed [W+3:0] next;
	always_comb begin
		next = $signed({4'b0, count});
		if (up && !down) next = next + $signed({{(W+1){1'b0}}, delta});
		else if (down && !up) next = next - $signed({{(W+1){1'b0}}, delta});
		if (next < 0) next = 0;
		if (next > $signed({4'b0, {W{1'b1}}})) next = $signed({4'b0, {W{1'b1}}});
	end
	always_ff @(posedge clk) count <= rst ? '0 : next[W-1:0];
endmodule
