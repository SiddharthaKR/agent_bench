// Credit counter with an explicit signed delta and a next-value block.
module credit_counter #(
	parameter int W = 4
) (
	input  logic         clk,
	input  logic         rst,
	input  logic         inc,
	input  logic         dec,
	output logic [W-1:0] credits,
	output logic         none,
	output logic         maxed
);
	localparam logic [W-1:0] TOP = '1;
	logic [W-1:0] next;
	logic signed [1:0] delta;
	always_comb begin
		delta = 2'sd0;
		if (inc && credits != TOP) delta = delta + 2'sd1;
		if (dec && credits != '0) delta = delta - 2'sd1;
		next = credits;
		if (delta == 2'sd1) next = credits + 1'b1;
		else if (delta == -2'sd1) next = credits - 1'b1;
	end
	always_ff @(posedge clk) credits <= rst ? '0 : next;
	assign none = (credits == '0);
	assign maxed = (credits == TOP);
endmodule
