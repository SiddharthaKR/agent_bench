`timescale 1ns/1ps
module IBUFDS(input wire I, IB, output wire O);
    assign O = I;
endmodule

module board_tb;
    reg clk = 0;
    always #5 clk = ~clk;
    reg reset_sw = 1;
    wire [3:0] led;
    kcu116_led_pattern #(.DIVIDER(3)) dut (
        .clk_p(clk), .clk_n(~clk), .reset_sw(reset_sw), .led(led)
    );
    integer errors = 0;
    task expect_led(input [3:0] expected);
        #1;
        if (led !== expected) begin
            errors = errors + 1;
            $error("time %0d ns: led expected %b, got %b", $time, expected, led);
            if (errors >= 8) $fatal(1, "stopping after %0d mismatches", errors);
        end
    endtask
    integer step, i;
    initial begin
        repeat (4) @(posedge clk);
        expect_led(4'b0001);
        @(negedge clk) reset_sw = 0;
        // The reset passes a two-flop synchronizer, so it releases two edges after the switch drops.
        repeat (2) @(posedge clk);
        for (step = 0; step < 8; step = step + 1) begin
            for (i = 0; i < 3; i = i + 1) begin
                expect_led(4'b0001 << (step % 4));
                @(posedge clk);
            end
        end
        @(negedge clk) reset_sw = 1;
        repeat (3) @(posedge clk);
        expect_led(4'b0001);
        if (errors > 0) $fatal(1, "%0d mismatches", errors);
        $display("KCU116_BOARD_PASS");
        $finish;
    end
endmodule
