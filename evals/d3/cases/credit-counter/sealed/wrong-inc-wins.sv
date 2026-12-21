// Credit counter: inc grants one credit, dec spends one. Saturates at 0 and at the maximum.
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
	assign none  = credits == '0;
	assign maxed = credits == '1;
	wire do_inc = inc && !maxed;
	wire do_dec = dec && !none;
	always_ff @(posedge clk) begin
		if (rst) credits <= '0;
		else begin
			if (do_dec) credits <= credits - 1'b1;
			if (do_inc) credits <= credits + 1'b1;
		end
	end
endmodule
