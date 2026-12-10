// WRONG VARIANT (reset_synchronizer): a one-flop synchronizer releases reset after one clock edge.
module reset_sync (
	input  logic clk,
	input  logic arst_in,
	output logic rst_out
);
	logic s = 1'b1;
	always_ff @(posedge clk or posedge arst_in)
		if (arst_in) s <= 1'b1;
		else s <= 1'b0;
	assign rst_out = s;
endmodule
