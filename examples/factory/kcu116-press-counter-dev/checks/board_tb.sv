`timescale 1ns/1ps
module IBUFDS(input wire I, IB, output wire O);
    assign O = I;
endmodule

module board_tb;
    reg clk = 0;
    always #5 clk = ~clk;
    reg reset_sw = 1, button = 0;
    wire [3:0] led;
    kcu116_press_counter #(.STABLE_CYCLES(3)) dut (
        .clk_p(clk), .clk_n(~clk), .reset_sw(reset_sw), .button(button), .led(led)
    );
    task apply(input bit reset, input bit pressed, input integer cycles, input [3:0] expected);
        @(negedge clk);
        reset_sw = reset;
        button = pressed;
        repeat (cycles) @(posedge clk);
        #1;
        if (led !== expected) $fatal(1, "LED count expected %0d, got %0d", expected, led);
    endtask
    initial begin
        apply(1, 0, 6, 0);
        apply(0, 0, 4, 0);
        apply(0, 1, 2, 0);
        apply(0, 0, 6, 0);
        apply(0, 1, 4, 0);
        apply(0, 1, 1, 1);
        apply(0, 1, 8, 1);
        apply(0, 0, 5, 1);
        apply(0, 1, 5, 2);
        apply(1, 0, 4, 0);
        $display("KCU116_BOARD_PASS");
        $finish;
    end
endmodule
