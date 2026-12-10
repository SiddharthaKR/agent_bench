// EVALUATOR CONTROL (scripted): two-flop reset synchronizer, asynchronous assert, synchronous release after two clock edges.
module reset_sync (
	input  logic clk,
	input  logic arst_in,
	output logic rst_out
);
	(* ASYNC_REG = "TRUE" *) logic [1:0] s = 2'b11;
	always_ff @(posedge clk or posedge arst_in)
		if (arst_in) s <= 2'b11;
		else s <= {s[0], 1'b0};
	assign rst_out = s[1];
endmodule
