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
	logic [W:0] inc;
	logic at_end;
	always_comb begin
		inc = {1'b0, cnt} + 1'b1;
		at_end = (inc == (W+1)'(N));
	end
	assign wrap = en & at_end;
	always_ff @(posedge clk) begin
		if (rst) cnt <= '0;
		else if (en) cnt <= at_end ? '0 : inc[W-1:0];
	end
endmodule
