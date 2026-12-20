// Same pipeline written as a two-entry shift register of a packed beat {valid, last, data}.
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
	logic [9:0] st0, st1;
	always_ff @(posedge clk) begin
		if (rst) begin
			st0[9] <= 1'b0;
			st1[9] <= 1'b0;
		end else if (en) begin
			st0 <= {in_valid, in_last, in_data + 8'd3};
			st1 <= st0;
		end
	end
	assign {out_valid, out_last, out_data} = st1;
endmodule
