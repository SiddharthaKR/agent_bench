// Same behaviour with one extra pointer bit and level derived from the pointers.
module ring_buf #(
	parameter int W = 8,
	parameter int DEPTH = 8
) (
	input  logic                     clk,
	input  logic                     rst,
	input  logic                     push,
	input  logic [W-1:0]             din,
	input  logic                     pop,
	output logic [W-1:0]             dout,
	output logic [$clog2(DEPTH):0]   level
);
	localparam int AW = $clog2(DEPTH);
	logic [W-1:0] mem [DEPTH];
	logic [AW:0] wp, rp;
	assign level = wp - rp;
	assign dout = mem[rp[AW-1:0]];
	wire empty = (wp == rp);
	wire full = (level == (AW+1)'(DEPTH));
	wire drop = (pop && !empty) || (push && full);
	always_ff @(posedge clk) begin
		if (rst) begin
			wp <= '0; rp <= '0;
		end else begin
			if (push) begin mem[wp[AW-1:0]] <= din; wp <= wp + 1'b1; end
			if (drop) rp <= rp + 1'b1;
		end
	end
endmodule
