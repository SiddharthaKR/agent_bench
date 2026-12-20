// Round-robin arbiter: the requester after the last grant has highest priority; grant is one-hot and combinational.
module rr_arb #(
	parameter int N = 4
) (
	input  logic         clk,
	input  logic         rst,
	input  logic [N-1:0] req,
	output logic [N-1:0] grant
);
	localparam int AW = $clog2(N);
	logic [AW-1:0] ptr;
	always_comb begin
		grant = '0;
		for (int k = 0; k < N; k++) begin
			if (grant == '0 && req[(int'(ptr) + k) % N]) grant[(int'(ptr) + k) % N] = 1'b1;
		end
	end
	always_ff @(posedge clk) begin
		if (rst) ptr <= '0;
		else begin
			for (int i = 0; i < N; i++) begin
				if (grant[i]) ptr <= (i == N - 1) ? '0 : AW'(i + 1);
			end
		end
	end
endmodule
