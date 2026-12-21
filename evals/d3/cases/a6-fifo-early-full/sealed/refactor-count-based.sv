// Count-based FIFO: legitimate rewrite of the reference (occupancy register, narrow pointers).
module sync_fifo #(
	parameter int WIDTH = 8,
	parameter int DEPTH = 16
) (
	input  logic             clk,
	input  logic             rst,
	input  logic             wr_en,
	input  logic [WIDTH-1:0] wr_data,
	input  logic             rd_en,
	output logic [WIDTH-1:0] rd_data,
	output logic             full,
	output logic             empty
);
	localparam int AW = $clog2(DEPTH);
	logic [WIDTH-1:0] mem [DEPTH];
	logic [AW-1:0] wp, rp;
	logic [AW:0] count;
	logic push, pop;
	assign empty = count == 0;
	assign full = count == (AW+1)'(DEPTH);
	assign rd_data = mem[rp];
	assign push = wr_en && !full;
	assign pop = rd_en && !empty;
	always_ff @(posedge clk) begin
		if (rst) begin
			wp <= '0; rp <= '0; count <= '0;
		end else begin
			if (push) begin mem[wp] <= wr_data; wp <= wp + 1'b1; end
			if (pop) rp <= rp + 1'b1;
			case ({push, pop})
				2'b10: count <= count + 1'b1;
				2'b01: count <= count - 1'b1;
				default: ;
			endcase
		end
	end
endmodule
