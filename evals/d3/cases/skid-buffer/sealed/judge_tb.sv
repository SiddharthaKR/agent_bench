// Sealed judge for skid_buf: scoreboard + stability over long random traffic at several valid/ready densities, and resets while the skid slot is full.
module jt #(parameter int PV = 70, parameter int PR = 50, parameter bit RESETS = 0) (input logic clk, output logic done, output logic failed);
	localparam int W = 8;
	logic rst = 1, in_valid = 0, out_ready = 0;
	logic [W-1:0] in_data = '0;
	wire in_ready, out_valid;
	wire [W-1:0] out_data;
	skid_buf #(.W(W)) dut (.clk(clk), .rst(rst), .in_valid(in_valid), .in_ready(in_ready), .in_data(in_data), .out_valid(out_valid), .out_ready(out_ready), .out_data(out_data));
	logic [W-1:0] q[$];
	logic [W-1:0] next = 8'h01, held = '0;
	bit holding = 0;
	int cyc = 0, moved = 0;
	initial begin done = 0; failed = 0; end
	task automatic fail(input string m);
		if (!failed) begin failed = 1; $display("FAIL: PV=%0d PR=%0d cycle %0d: %s", PV, PR, cyc, m); end
	endtask
	always @(posedge clk) begin
		cyc++;
		if (rst) begin q.delete(); holding = 0; end
		else begin
			if (in_ready === 1'bx) fail("in_ready unknown");
			if (holding && (out_valid !== 1'b1 || out_data !== held)) fail("stalled output changed or dropped");
			holding = out_valid === 1'b1 && !out_ready;
			held = out_data;
			if (in_valid && in_ready === 1'b1) q.push_back(in_data);
			if (out_valid === 1'bx) fail("out_valid unknown");
			if (out_valid === 1'b1 && out_ready) begin
				if (q.size() == 0) fail($sformatf("output word %h with nothing outstanding", out_data));
				else begin
					if (out_data !== q[0]) fail($sformatf("output %h expected %h", out_data, q[0]));
					q.delete(0); moved++;
				end
			end
		end
	end
	task automatic drive();
		@(negedge clk);
		if (!(in_valid && in_ready !== 1'b1)) begin in_valid = ($urandom % 100) < PV; if (in_valid) in_data = next; end
		out_ready = ($urandom % 100) < PR;
		#1 if (in_valid && in_ready === 1'b1) next++;
	endtask
	task automatic do_reset();
		@(negedge clk) rst = 1; in_valid = 0;
		@(negedge clk);
		@(negedge clk) rst = 0;
		#1 if (out_valid !== 1'b0) fail("out_valid high after reset");
		if (in_ready !== 1'b1) fail("in_ready low after reset");
	endtask
	initial begin
		repeat (2) @(posedge clk);
		do_reset();
		for (int i = 0; i < 4000; i++) begin
			drive();
			// Make a reset land while the skid slot is occupied: stall the output for a few cycles, then reset.
			if (RESETS && i % 700 == 699) begin
				repeat (3) begin @(negedge clk); out_ready = 0; if (!(in_valid && in_ready !== 1'b1)) begin in_valid = 1; in_data = next; end #1 if (in_valid && in_ready === 1'b1) next++; end
				do_reset();
			end
		end
		in_valid = 0; out_ready = 1;
		repeat (10) @(negedge clk);
		if (q.size() != 0) fail($sformatf("%0d words never left the buffer", q.size()));
		if (moved < 100) fail($sformatf("INCONCLUSIVE only %0d words moved", moved));
		done = 1;
	end
endmodule

module judge_tb;
	logic clk = 0;
	always #5 clk = ~clk;
	wire [3:0] d, f;
	jt #(95, 50, 0) a (.clk(clk), .done(d[0]), .failed(f[0]));
	jt #(60, 85, 0) b (.clk(clk), .done(d[1]), .failed(f[1]));
	jt #(90, 10, 0) c (.clk(clk), .done(d[2]), .failed(f[2]));
	jt #(80, 40, 1) e (.clk(clk), .done(d[3]), .failed(f[3]));
	initial begin
		wait (&d);
		if (!(|f)) $display("PASS: skid buffer judge");
		$finish;
	end
	initial begin #60000000; $display("FAIL: timeout"); $finish; end
endmodule
