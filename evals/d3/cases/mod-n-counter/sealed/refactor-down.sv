// Same interface, implemented with a down counter and a mirrored output.
module modn_counter #(
	parameter int N = 10,
	parameter int W = 4
) (
	input  logic         clk,
	input  logic         rst,
	input  logic         en,
	output logic [W-1:0] cnt,
	output logic         wrap
);
	logic [W-1:0] left;
	assign cnt = W'(N - 1) - left;
	assign wrap = en && left == '0;
	always_ff @(posedge clk) begin
		if (rst) left <= W'(N - 1);
		else if (en) left <= (left == '0) ? W'(N - 1) : left - 1'b1;
	end
endmodule
