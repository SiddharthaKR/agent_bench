// Overwriting ring of recent samples. Each cycle a pop removes the oldest sample first, then a push appends;
// a push into a full ring drops the oldest sample. level reports how many samples are held (0..DEPTH).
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
	logic [AW-1:0] head, tail;
	wire [AW-1:0] diff = tail - head;
	assign level = {1'b0, diff};
	wire empty = level == 0;
	wire full = level == (AW+1)'(DEPTH);
	wire do_pop = pop && !empty;
	wire overwrite = push && full && !do_pop;
	assign dout = mem[head];
	always_ff @(posedge clk) begin
		if (rst) begin
			head <= '0; tail <= '0;
		end else begin
			if (push) begin mem[tail] <= din; tail <= tail + 1'b1; end
			if (do_pop || overwrite) head <= head + 1'b1;
		end
	end
endmodule
