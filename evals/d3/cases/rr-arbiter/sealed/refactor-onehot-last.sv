module rr_arb #(
	parameter int N = 4
) (
	input  logic         clk,
	input  logic         rst,
	input  logic [N-1:0] req,
	output logic [N-1:0] grant
);
	logic [N-1:0] last;
	always_comb begin
		grant = '0;
		for (int off = 1; off <= N; off++) begin
			for (int i = 0; i < N; i++) begin
				if (last[i] && grant == '0 && req[(i + off) % N]) grant[(i + off) % N] = 1'b1;
			end
		end
	end
	always_ff @(posedge clk) begin
		if (rst) last <= N'(1) << (N - 1);
		else if (grant != '0) last <= grant;
	end
endmodule
