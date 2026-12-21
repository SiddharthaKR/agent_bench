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
	logic v1, l1;
	logic [7:0] d1;
	always_ff @(posedge clk) begin
		if (rst) begin v1 <= 0; out_valid <= 0; end
		else if (en) begin v1 <= in_valid; out_valid <= v1; end
	end
	always_ff @(posedge clk) if (en) begin
		d1 <= in_data + 3;
		out_data <= d1;
		l1 <= in_last;
		out_last <= l1;
	end
endmodule
