module credit_counter #(
	parameter int W = 4
) (
	input  logic         clk,
	input  logic         rst,
	input  logic         inc,
	input  logic         dec,
	output logic [W-1:0] credits,
	output logic         none,
	output logic         maxed
);
	assign none  = ~|credits;
	assign maxed = &credits;
	always_ff @(posedge clk) begin
		if (rst) credits <= '0;
		else begin
			case ({inc && !maxed, dec && !none})
				2'b10: credits <= credits + 1'b1;
				2'b01: credits <= credits - 1'b1;
				default: credits <= credits;
			endcase
		end
	end
endmodule
