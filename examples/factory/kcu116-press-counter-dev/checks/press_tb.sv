`timescale 1ns/1ns
module press_tb;
    localparam integer QUALIFY = 3;
    reg clk = 0;
    always #5 clk = ~clk;
    reg rst = 1, pressed = 0;
    wire [3:0] count;
    press_counter #(.STABLE_CYCLES(QUALIFY)) dut (.*);
    integer consecutive_samples = 0;
    reg last_sample = 0;
    always @(posedge clk) begin
        if (rst) consecutive_samples = 0;
        else if (last_sample == pressed) consecutive_samples = consecutive_samples + 1;
        else consecutive_samples = 1;
        last_sample = pressed;
    end

    task sample(input bit reset, input bit level, input int cycles, input [3:0] expected);
        @(negedge clk);
        rst = reset;
        pressed = level;
        repeat (cycles) @(posedge clk);
        #1;
        if (count !== expected)
            $fatal(1, "time %0d ns: at the sampled edge with button=%0b, stable for %0d cycles (threshold=%0d), expected count %0d, got %0d",
                   $time - 1, level, consecutive_samples, QUALIFY, expected, count);
    endtask

    integer i;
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
        $display("PRESS_COUNTER_PASS");
        $finish;
    end
endmodule
