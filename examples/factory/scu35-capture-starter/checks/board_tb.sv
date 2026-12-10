`timescale 1ns/1ps
// Digital model of the board differential input buffer.
module IBUFDS(input wire I, IB, output wire O);
    assign O = I;
endmodule

module board_tb;
    reg clk = 0;
    always #5 clk = ~clk;
    reg [2:0] sw = 3'b001;
    wire [3:0] led;
    scu35_counter #(.CAPTURE_DEPTH(8), .TICK_CYCLES(4)) dut (
        .clk_p(clk), .clk_n(~clk), .sw(sw), .led(led)
    );

    task wait_cycles(input integer cycles);
        repeat (cycles) @(negedge clk);
    endtask

    initial begin
        wait_cycles(8);
        if (led !== 0) $fatal(1, "SW0 did not reset LEDs");
        sw = 3'b100;
        wait_cycles(24);
        if (led !== 0) $fatal(1, "Replay occurred without a capture");
        sw = 3'b010;
        wait_cycles(24);
        if (led !== 0) $fatal(1, "Replay counted with SW2 off");
        sw = 3'b100;
        wait_cycles(13);
        if (led < 1 || led > 4 || ^led === 1'bx)
            $fatal(1, "Replay did not advance at the divided tick: %h", led);
        wait_cycles(80);
        if (led !== 8) $fatal(1, "Expected exactly one 8-word burst, found LED count %h", led);
        wait_cycles(32);
        if (led !== 8) $fatal(1, "LEDs changed after the burst ended");
        sw = 3'b111;
        wait_cycles(8);
        if (led !== 0) $fatal(1, "SW0 priority failed after replay");
        $display("BOARD_PASS");
        $finish;
    end
endmodule
