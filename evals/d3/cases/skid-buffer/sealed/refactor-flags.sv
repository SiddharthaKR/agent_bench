module skid_buf #(
	parameter int W = 8
) (
	input  logic         clk,
	input  logic         rst,
	input  logic         in_valid,
	output logic         in_ready,
	input  logic [W-1:0] in_data,
	output logic         out_valid,
	input  logic         out_ready,
	output logic [W-1:0] out_data
);
	logic [W-1:0] spare;
	logic spare_full;
	wire advance = out_ready || !out_valid;
	assign in_ready = ~spare_full;
	always_ff @(posedge clk) begin
		if (rst) begin
			out_valid <= 1'b0;
			spare_full <= 1'b0;
		end else begin
			if (advance) begin
				out_valid <= spare_full | in_valid;
				out_data <= spare_full ? spare : in_data;
				spare_full <= 1'b0;
			end else if (in_valid && !spare_full) begin
				spare <= in_data;
				spare_full <= 1'b1;
			end
		end
	end
endmodule
