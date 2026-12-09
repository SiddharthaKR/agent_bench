`timescale 1ns/1ns
module press_tb;
    localparam integer QUALIFY = 3;
    reg clk = 0;
    always #5 clk = ~clk;
    reg rst = 1, pressed = 0;
    wire [3:0] count;
    press_counter #(.STABLE_CYCLES(QUALIFY)) dut (.*);
    // Reference view of the specification, printed at a wrong edge: the sampled input, how many consecutive
    // samples it had before and at this edge, and the level the specification says is accepted.
    integer consecutive_samples = 0;
    integer previous_samples = 0;
    integer edge_number = 0;
    reg last_sample = 0;
    reg accepted_level = 0;
    always @(posedge clk) begin
        edge_number = edge_number + 1;
        previous_samples = consecutive_samples;
        if (rst) consecutive_samples = 0;
        else if (last_sample == pressed) consecutive_samples = consecutive_samples + 1;
        else consecutive_samples = 1;
        last_sample = pressed;
        if (rst) accepted_level = 0;
        else if (consecutive_samples >= QUALIFY) accepted_level = pressed;
    end

    task sample(input bit reset, input bit level, input int cycles, input [3:0] expected);
        @(negedge clk);
        rst = reset;
        pressed = level;
        repeat (cycles) @(posedge clk);
        #1;
        if (count !== expected) begin
            // Format: time <t> ns: <signal> expected <v>, got <v>. Keep going so the pattern over several mismatches is visible.
            errors = errors + 1;
            $error("time %0d ns: count expected %0d, got %0d (edge=%0d, sampled=%0b, stable %0d samples now and %0d on the edge before, threshold=%0d, accepted level should be %0b)",
                   $time - 1, expected, count, edge_number, pressed, consecutive_samples, previous_samples, QUALIFY, accepted_level);
            if (errors >= 8) $fatal(1, "stopping after %0d mismatches", errors);
        end
    endtask

    integer i;
    integer errors = 0;
    initial begin
        $dumpfile("runs/simulation/core.vcd");
        $dumpvars(0, press_tb);
        sample(1, 0, 2, 0);
        sample(0, 1, 2, 0);
        sample(0, 0, 1, 0);
        sample(0, 1, 2, 0);
        sample(0, 1, 1, 1);
        sample(0, 1, 8, 1);
        sample(0, 0, 2, 1);
        sample(0, 1, 4, 1);
        for (i = 2; i < 19; i = i + 1) begin
            sample(0, 0, 3, i > 16 ? 15 : i - 1);
            sample(0, 1, 3, i > 15 ? 15 : i);
        end
        sample(1, 1, 1, 0);
        sample(0, 1, 2, 0);
        sample(0, 1, 1, 1);
        if (errors > 0) $fatal(1, "%0d mismatches", errors);
        $display("PRESS_COUNTER_PASS");
        $finish;
    end
endmodule
