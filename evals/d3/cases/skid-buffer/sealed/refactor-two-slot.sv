// Two-slot queue with the same ready/valid behaviour: a legitimate different structure.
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
	logic [W-1:0] slot0, slot1;
	logic [1:0] n;
	wire take = in_valid && in_ready;
	wire give = out_valid && out_ready;
	assign in_ready = n != 2'd2;
	assign out_valid = n != 2'd0;
	assign out_data = slot0;
	always_ff @(posedge clk) begin
		if (rst) n <= 2'd0;
		else begin
			case ({take, give})
				2'b10: begin
					if (n == 2'd0) slot0 <= in_data; else slot1 <= in_data;
					n <= n + 2'd1;
				end
				2'b01: begin slot0 <= slot1; n <= n - 2'd1; end
				2'b11: begin
					if (n == 2'd1) slot0 <= in_data; else begin slot0 <= slot1; slot1 <= in_data; end
				end
				default: ;
			endcase
		end
	end
endmodule
