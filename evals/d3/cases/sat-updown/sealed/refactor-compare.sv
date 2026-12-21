// Saturation by comparison against the remaining headroom instead of a carry bit.
module sat_updown #(
	parameter int W = 6
) (
	input  logic         clk,
	input  logic         rst,
	input  logic         up,
	input  logic         down,
	input  logic [2:0]   delta,
	output logic [W-1:0] count
);
	localparam logic [W-1:0] TOP = '1;
	wire [W-1:0] room = TOP - count;
	wire [W-1:0] d = W'(delta);
	always_ff @(posedge clk) begin
		if (rst) count <= '0;
		else begin
			case ({up, down})
				2'b10: count <= (d > room) ? TOP : count + d;
				2'b01: count <= (d > count) ? '0 : count - d;
				default: ;
			endcase
		end
	end
endmodule
