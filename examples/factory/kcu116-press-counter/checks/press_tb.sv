`timescale 1ns/1ps
module press_tb;
    reg clk = 0;
    always #5 clk = ~clk;
    reg rst = 1, pressed = 0;
    wire [3:0] count;
    press_counter #(.STABLE_CYCLES(3)) dut (.*);

    task sample(input bit reset, input bit level, input int cycles, input [3:0] expected);
        @(negedge clk);
        rst = reset;
        pressed = level;
        repeat (cycles) @(posedge clk);
        #1;
        if (count !== expected) $fatal(1, "expected count %0d, got %0d", expected, count);
    endtask

    integer i;
    initial begin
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
