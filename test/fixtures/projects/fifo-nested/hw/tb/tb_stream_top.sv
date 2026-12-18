// Self-checking bench: fills the top-level FIFO, then drains it in order.
module tb_stream_top;
	logic clk = 0, rst = 1, in_valid = 0, out_ready = 0;
	logic [7:0] in_data = 0;
	wire in_ready, out_valid;
	wire [7:0] out_data;
	int accepted = 0;
	stream_top dut (.*);
	always #5 clk = ~clk;
	initial begin
		repeat (2) @(posedge clk);
		#1 rst = 0;
		in_valid = 1;
		while (in_ready) begin
			in_data = accepted[7:0];
			@(posedge clk);
			#1 accepted++;
		end
		in_valid = 0;
		if (accepted < 2) $fatal(1, "FAIL: accepted %0d words", accepted);
		out_ready = 1;
		for (int i = 0; i < accepted; i++) begin
			if (!out_valid || out_data !== i[7:0]) $fatal(1, "FAIL: word %0d read %0d", i, out_data);
			@(posedge clk);
			#1;
		end
		if (out_valid) $fatal(1, "FAIL: FIFO not empty after %0d reads", accepted);
		$display("PASS: %0d words in order", accepted);
		$finish;
	end
endmodule
