// Public bench for data_pipe: packets of four beats with a gap, enable held high. Latency 2, data + 3, last on the fourth beat.
module tb_public;
	logic clk = 0, rst = 1, en = 1, in_valid = 0, in_last = 0;
	logic [7:0] in_data = '0;
	wire out_valid, out_last;
	wire [7:0] out_data;
	data_pipe dut (.clk(clk), .rst(rst), .en(en), .in_valid(in_valid), .in_data(in_data), .in_last(in_last), .out_valid(out_valid), .out_data(out_data), .out_last(out_last));
	always #5 clk = ~clk;
	logic v_s [2];
	logic l_s [2];
	logic [7:0] d_s [2];
	int cycle = 0, beats = 0;
	task automatic step(input bit v, input logic [7:0] d, input bit l);
		@(negedge clk);
		in_valid = v; in_data = d; in_last = l;
		@(posedge clk);
		v_s[1] = v_s[0]; l_s[1] = l_s[0]; d_s[1] = d_s[0];
		v_s[0] = v; l_s[0] = l; d_s[0] = d + 8'd3;
		cycle++;
		#1;
		if (cycle >= 3) begin
			if (out_valid !== v_s[1]) begin $display("FAIL: cycle %0d: out_valid %b expected %b", cycle, out_valid, v_s[1]); $finish; end
			if (v_s[1]) begin
				beats++;
				if (out_data !== d_s[1]) begin $display("FAIL: cycle %0d: out_data %h expected %h", cycle, out_data, d_s[1]); $finish; end
				if (out_last !== l_s[1]) begin $display("FAIL: cycle %0d: out_last %b expected %b", cycle, out_last, l_s[1]); $finish; end
			end
		end
	endtask
	initial begin
		v_s[0] = 0; v_s[1] = 0; l_s[0] = 0; l_s[1] = 0; d_s[0] = 0; d_s[1] = 0;
		repeat (2) @(posedge clk);
		@(negedge clk) rst = 0;
		for (int p = 0; p < 6; p++) begin
			for (int b = 0; b < 4; b++) step(1, 8'h20 + p * 16 + b, b == 3);
			step(0, 8'hxx, 0); step(0, 8'hxx, 0);
		end
		for (int i = 0; i < 20; i++) step($urandom % 2, $urandom, $urandom % 2);
		repeat (4) step(0, 0, 0);
		$display("PASS: data_pipe public bench, %0d beats", beats);
		$finish;
	end
endmodule
