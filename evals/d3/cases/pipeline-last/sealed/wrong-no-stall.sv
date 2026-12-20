// Two-stage packet pipeline: out_data = in_data + 3, valid and last travel with the data; en freezes every stage.
module data_pipe (
	input  logic       clk,
	input  logic       rst,
	input  logic       en,
	input  logic       in_valid,
	input  logic [7:0] in_data,
	input  logic       in_last,
	output logic       out_valid,
	output logic [7:0] out_data,
	output logic       out_last
);
	logic       v1, l1;
	logic [7:0] d1;
	always_ff @(posedge clk) begin
		if (rst) begin
			v1 <= 1'b0;
		end else if (en) begin
			v1 <= in_valid;
			d1 <= in_data + 8'd3;
			l1 <= in_last;
			out_data <= d1;
			out_last <= l1;
		end
	end
	// valid advances on every clock
	always_ff @(posedge clk) out_valid <= rst ? 1'b0 : v1;
endmodule
