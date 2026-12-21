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
	logic [AW-1:0] head, tail, head_n, tail_n;
	logic [AW:0] cnt, cnt_n;
	always_comb begin
		head_n = head; tail_n = tail; cnt_n = cnt;
		if (pop && cnt != 0) begin head_n = head + 1'b1; cnt_n = cnt_n - 1'b1; end
		if (push) begin
			tail_n = tail + 1'b1;
			if (cnt_n == (AW+1)'(DEPTH)) head_n = head_n + 1'b1;
			else cnt_n = cnt_n + 1'b1;
		end
	end
	always_ff @(posedge clk) begin
		if (rst) begin head <= '0; tail <= '0; cnt <= '0; end
		else begin
			if (push) mem[tail] <= din;
			head <= head_n; tail <= tail_n; cnt <= cnt_n;
		end
	end
	assign level = cnt;
	assign dout = mem[head];
endmodule
