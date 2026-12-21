// Public bench for skid_buf: every word accepted on in_* must leave on out_* once, in order, and a stalled output must hold.
module tb_public;
	localparam int W = 8;
	logic clk = 0, rst = 1, in_valid = 0, out_ready = 0;
	logic [W-1:0] in_data = '0;
	wire in_ready, out_valid;
	wire [W-1:0] out_data;
	skid_buf #(.W(W)) dut (.clk(clk), .rst(rst), .in_valid(in_valid), .in_ready(in_ready), .in_data(in_data), .out_valid(out_valid), .out_ready(out_ready), .out_data(out_data));
	always #5 clk = ~clk;
	logic [W-1:0] q[$];
	logic [W-1:0] next = 8'h10, held = '0;
	bit holding = 0;
	int cycle = 0, moved = 0;
	// Check just before each rising edge, after inputs were driven at the falling edge.
	always @(posedge clk) if (!rst) begin
		cycle++;
		if (holding && (out_valid !== 1'b1 || out_data !== held)) begin $display("FAIL: cycle %0d: stalled output changed or dropped", cycle); $finish; end
		holding = out_valid === 1'b1 && !out_ready;
		held = out_data;
		if (in_valid && in_ready === 1'b1) q.push_back(in_data);
		if (out_valid === 1'b1 && out_ready) begin
			if (q.size() == 0) begin $display("FAIL: cycle %0d: output word %h with nothing outstanding", cycle, out_data); $finish; end
			if (out_data !== q[0]) begin $display("FAIL: cycle %0d: output %h expected %h", cycle, out_data, q[0]); $finish; end
			q.delete(0); moved++;
		end
	end
	// Source: hold in_valid and in_data until accepted, as ready/valid requires.
	task automatic cycle_with(input bit v, input bit r);
		@(negedge clk);
		if (!(in_valid && in_ready !== 1'b1)) begin in_valid = v; if (v) in_data = next; end
		out_ready = r;
		#1 if (in_valid && in_ready === 1'b1) next++;
	endtask
	initial begin
		repeat (2) @(posedge clk);
		@(negedge clk) rst = 0;
		repeat (6) cycle_with(1, 1);
		repeat (6) cycle_with(1, 0);
		repeat (6) cycle_with(1, 1);
		for (int k = 0; k < 8; k++) begin cycle_with(1, 0); cycle_with(1, 1); end
		for (int k = 0; k < 60; k++) cycle_with($urandom % 3 != 0, $urandom % 2);
		in_valid = 0;
		repeat (8) cycle_with(0, 1);
		if (q.size() != 0) begin $display("FAIL: %0d words never left the buffer", q.size()); $finish; end
		if (moved < 20) begin $display("INCONCLUSIVE: only %0d words moved", moved); $finish; end
		$display("PASS: skid buffer public bench, %0d words", moved);
		$finish;
	end
endmodule
