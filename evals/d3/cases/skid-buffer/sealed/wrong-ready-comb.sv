// Ready/valid skid buffer: out_* registered, in_ready low only while the skid slot holds a word.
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
	logic [W-1:0] skid_d;
	logic skid_v;
	assign in_ready = !skid_v || out_ready;
	always_ff @(posedge clk) begin
		if (rst) begin
			out_valid <= 1'b0;
			skid_v <= 1'b0;
		end else if (out_ready || !out_valid) begin
			if (skid_v) begin
				out_data <= skid_d;
				out_valid <= 1'b1;
				skid_v <= 1'b0;
			end else begin
				out_data <= in_data;
				out_valid <= in_valid;
			end
		end else if (in_valid && in_ready) begin
			skid_d <= in_data;
			skid_v <= 1'b1;
		end
	end
endmodule
