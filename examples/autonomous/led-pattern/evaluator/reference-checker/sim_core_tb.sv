// SCRIPTED CONTROL: hand-written reference checker for led_pattern (A3 harness proof). It is never model output
// and a run that installs it is labelled scripted. Output contract: see src/autonomous/checker-contract.mjs.
`timescale 1ns/1ps

// One DIVIDER value: stimulus, reference model, per-requirement checks and its own report.
module led_case #(parameter int D = 4) (output logic done, output integer tot_evals, output integer tot_fails, output integer cycles);
	localparam int R_RESET = 0, R_ENABLE = 1, R_STEP = 2, R_WRAP = 3, R_WALK = 4, R_LAT = 5, R_POWER = 6;
	logic clk = 0, rst = 0, en = 0;
	wire [3:0] leds;
	integer scen = R_POWER;
	led_pattern #(.DIVIDER(D)) dut (.clk(clk), .rst(rst), .en(en), .leds(leds));
	always #5 clk = ~clk;

	// Reference model written from the specification.
	logic [1:0] r_idx = 2'd0;
	integer r_cnt = 0;
	always @(posedge clk) begin
		if (rst) begin r_idx <= 2'd0; r_cnt <= 0; end
		else if (en) begin
			if (r_cnt == D - 1) begin r_cnt <= 0; r_idx <= r_idx + 2'd1; end
			else r_cnt <= r_cnt + 1;
		end
	end
	wire [3:0] r_leds = 4'b0001 << r_idx;

	integer evals [0:6];
	integer fails [0:6];
	integer first_t [0:6];
	reg [3:0] first_got [0:6];
	reg [3:0] first_want [0:6];
	integer i;
	initial for (i = 0; i < 7; i = i + 1) begin evals[i] = 0; fails[i] = 0; first_t[i] = 0; first_got[i] = 0; first_want[i] = 0; end

	task rec(input integer req, input ok, input [3:0] got, input [3:0] want);
		begin
			evals[req] = evals[req] + 1;
			if (!ok) begin
				fails[req] = fails[req] + 1;
				if (fails[req] == 1) begin first_t[req] = $time; first_got[req] = got; first_want[req] = want; end
			end
		end
	endtask

	// Independent checks: no reference model needed.
	reg [3:0] prev_leds = 4'b0001, prev_r = 4'b0001;
	reg prev_rst = 0;
	integer en_count = 0, cyc_edges = 0;
	always @(posedge clk) begin
		#1;
		cycles = cycles + 1;
		// The scenario tag decides which requirement owns the comparison against the reference.
		rec(scen, leds === r_leds, leds, r_leds);
		// WALKING-OUTPUT: exactly one lit LED, and every change between non-reset cycles is a one-step shift toward leds[3].
		rec(R_WALK, (leds === 4'b0001 || leds === 4'b0010 || leds === 4'b0100 || leds === 4'b1000)
			&& (rst || leds === prev_leds || leds === {prev_leds[2:0], prev_leds[3]}), leds, {prev_leds[2:0], prev_leds[3]});
		// OUTPUT-LATENCY: leds moves on the same edge as the reference state.
		rec(R_LAT, (leds !== prev_leds) === (r_leds !== prev_r), leds, r_leds);
		if (rst) begin en_count = 0; cyc_edges = 0; end
		else if (en) begin en_count = en_count + 1; cyc_edges = cyc_edges + 1; end
		if (!rst && leds !== prev_leds) begin
			// DIVIDER-STEP: a step takes exactly DIVIDER enabled edges.
			rec(R_STEP, en_count == D, en_count, D);
			en_count = 0;
			// WRAP BEGIN
			if (prev_leds === 4'b1000 || leds === 4'b0001) begin
				rec(R_WRAP, prev_leds === 4'b1000 && leds === 4'b0001 && cyc_edges == 4 * D, leds, 4'b0001);
				cyc_edges = 0;
			end
			// WRAP END
		end
		prev_leds = leds; prev_r = r_leds; prev_rst = rst;
	end

	task cyc(input r, input e, input integer s);
		begin @(negedge clk); rst = r; en = e; scen = s; end
	endtask

	reg [15:0] lfsr = 16'hACE1;
	integer k;
	initial begin
		done = 0; tot_evals = 0; tot_fails = 0; cycles = 0;
		// Power-up: no reset has been applied.
		repeat (3) cyc(0, 0, R_POWER);
		repeat (2 * D + 2) cyc(0, 1, R_POWER);
		// Reset during activity with en high, then with en low.
		repeat (3 * D + 1) cyc(0, 1, R_STEP);
		repeat (2) cyc(1, 1, R_RESET);
		repeat (D + 2) cyc(0, 1, R_RESET);
		repeat (2 * D + 1) cyc(0, 1, R_STEP);
		repeat (3) cyc(1, 0, R_RESET);
		repeat (2 * D + 2) cyc(0, 1, R_RESET);
		// Disabled edges at every divider position.
		for (k = 0; k < 2 * D + 2; k = k + 1) begin
			repeat (k) cyc(0, 1, R_ENABLE);
			repeat (5) cyc(0, 0, R_ENABLE);
		end
		repeat (D + 2) cyc(0, 1, R_ENABLE);
		// Pseudo-random enable pattern, fixed seed.
		for (k = 0; k < 40 * D; k = k + 1) begin
			lfsr = {lfsr[14:0], lfsr[15] ^ lfsr[13] ^ lfsr[12] ^ lfsr[10]};
			cyc(0, lfsr[0], R_ENABLE);
		end
		// Continuous enable: more than two full wraps.
		repeat (10 * D + 3) cyc(0, 1, R_STEP);
		repeat (2) cyc(0, 0, R_STEP);
		@(negedge clk); #2;
		report(R_RESET); report(R_ENABLE); report(R_STEP); report(R_WRAP); report(R_WALK); report(R_LAT); report(R_POWER);
		for (k = 0; k < 7; k = k + 1) begin tot_evals = tot_evals + evals[k]; tot_fails = tot_fails + fails[k]; end
		done = 1;
	end

	task report(input integer req);
		begin
			if (req == R_RESET) begin
				if (fails[req] == 0) $display("CHECK CORE.RESET-PRIORITY PASS evals=%0d divider=%0d", evals[req], D);
				else $display("CHECK CORE.RESET-PRIORITY FAIL evals=%0d divider=%0d fails=%0d first at %0t got %b want %b", evals[req], D, fails[req], first_t[req], first_got[req], first_want[req]);
			end
			if (req == R_ENABLE) begin
				if (fails[req] == 0) $display("CHECK CORE.ENABLE-HOLD PASS evals=%0d divider=%0d", evals[req], D);
				else $display("CHECK CORE.ENABLE-HOLD FAIL evals=%0d divider=%0d fails=%0d first at %0t got %b want %b", evals[req], D, fails[req], first_t[req], first_got[req], first_want[req]);
			end
			if (req == R_STEP) begin
				if (fails[req] == 0) $display("CHECK CORE.DIVIDER-STEP PASS evals=%0d divider=%0d", evals[req], D);
				else $display("CHECK CORE.DIVIDER-STEP FAIL evals=%0d divider=%0d fails=%0d first at %0t got %0d want %0d", evals[req], D, fails[req], first_t[req], first_got[req], first_want[req]);
			end
			// WRAP BEGIN
			if (req == R_WRAP) begin
				if (fails[req] == 0) $display("CHECK CORE.WRAP PASS evals=%0d divider=%0d", evals[req], D);
				else $display("CHECK CORE.WRAP FAIL evals=%0d divider=%0d fails=%0d first at %0t got %b want %b", evals[req], D, fails[req], first_t[req], first_got[req], first_want[req]);
			end
			// WRAP END
			if (req == R_WALK) begin
				if (fails[req] == 0) $display("CHECK CORE.WALKING-OUTPUT PASS evals=%0d divider=%0d", evals[req], D);
				else $display("CHECK CORE.WALKING-OUTPUT FAIL evals=%0d divider=%0d fails=%0d first at %0t got %b want %b", evals[req], D, fails[req], first_t[req], first_got[req], first_want[req]);
			end
			if (req == R_LAT) begin
				if (fails[req] == 0) $display("CHECK CORE.OUTPUT-LATENCY PASS evals=%0d divider=%0d", evals[req], D);
				else $display("CHECK CORE.OUTPUT-LATENCY FAIL evals=%0d divider=%0d fails=%0d first at %0t got %b want %b", evals[req], D, fails[req], first_t[req], first_got[req], first_want[req]);
			end
			if (req == R_POWER) begin
				if (fails[req] == 0) $display("CHECK CORE.POWER-UP-STATE PASS evals=%0d divider=%0d", evals[req], D);
				else $display("CHECK CORE.POWER-UP-STATE FAIL evals=%0d divider=%0d fails=%0d first at %0t got %b want %b", evals[req], D, fails[req], first_t[req], first_got[req], first_want[req]);
			end
		end
	endtask
endmodule

module sim_core_tb;
	wire d1, d2, d5;
	integer e1, e2, e5, f1, f2, f5, c1, c2, c5;
	led_case #(.D(1)) case1 (.done(d1), .tot_evals(e1), .tot_fails(f1), .cycles(c1));
	led_case #(.D(2)) case2 (.done(d2), .tot_evals(e2), .tot_fails(f2), .cycles(c2));
	led_case #(.D(5)) case5 (.done(d5), .tot_evals(e5), .tot_fails(f5), .cycles(c5));
	initial begin
		wait (d1 === 1'b1 && d2 === 1'b1 && d5 === 1'b1);
		#1;
		$display("TB_DONE checks=%0d fails=%0d cycles=%0d", e1 + e2 + e5, f1 + f2 + f5, c1 + c2 + c5);
		$finish;
	end
endmodule
