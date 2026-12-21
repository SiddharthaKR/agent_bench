module stream_top (
	input  logic       clk,
	input  logic       rst,
	input  logic       in_valid,
	input  logic [7:0] in_data,
	input  logic       out_ready,
	output logic       in_ready,
	output logic       out_valid,
	output logic [7:0] out_data
);
	logic full, empty;
	assign in_ready = !full;
	assign out_valid = !empty;
	sync_fifo #(.WIDTH(8), .DEPTH(16)) u_fifo (
		.clk(clk), .rst(rst),
		.wr_en(in_valid), .wr_data(in_data),
		.rd_en(out_ready), .rd_data(out_data),
		.full(full), .empty(empty)
	);
endmodule
