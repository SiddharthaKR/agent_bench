// Modulo-N counter: counts 0..N-1 while en is high; wrap pulses on the cycle that returns the count to zero.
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
	localparam logic [W-1:0] LAST = W'(N - 2);
	assign wrap = en && cnt == LAST;
	always_ff @(posedge clk) begin
		if (rst) cnt <= '0;
		else if (en) cnt <= (cnt == LAST) ? '0 : cnt + 1'b1;
	end
endmodule
