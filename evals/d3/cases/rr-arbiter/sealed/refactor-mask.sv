// Same arbitration with a thermometer mask and two fixed-priority picks.
module rr_arb #(
	parameter int N = 4
) (
	input  logic         clk,
	input  logic         rst,
	input  logic [N-1:0] req,
	output logic [N-1:0] grant
);
	logic [N-1:0] above;
	logic [N-1:0] hi, lo;
	function automatic logic [N-1:0] lowest(input logic [N-1:0] v);
		logic [N-1:0] r;
		r = '0;
		for (int i = N - 1; i >= 0; i--) if (v[i]) r = '0 | (N'(1) << i);
		return r;
	endfunction
	always_comb begin
		hi = req & above;
		lo = req;
		grant = (hi != '0) ? lowest(hi) : lowest(lo);
	end
	always_ff @(posedge clk) begin
		if (rst) above <= '1;
		else if (grant != '0) begin
			above <= '0;
			for (int i = 0; i < N; i++) if (grant[i]) for (int j = i + 1; j < N; j++) above[j] <= 1'b1;
		end
	end
endmodule
