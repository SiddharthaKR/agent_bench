// Saturating up/down counter: up adds delta, down subtracts delta, both or neither holds. Clamps at 0 and at the all-ones maximum.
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
	localparam logic [W-1:0] MAXV = '1;
	wire [W-1:0] sum  = count + delta;
	wire [W:0] wide = {1'b0, count};
	wire [W:0] diff = wide - (W+1)'(delta);
	always_ff @(posedge clk) begin
		if (rst) count <= '0;
		else if (up && !down) count <= (sum > MAXV) ? MAXV : sum;
		else if (down && !up) count <= diff[W] ? '0 : diff[W-1:0];
	end
endmodule
