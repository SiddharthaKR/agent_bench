`timescale 1ns/1ns
// Public core check from spec/SPEC.md: one checker per DIVIDER (1, 2 and 5) against a reference model.
module led_checker #(parameter integer DIVIDER = 4) (input wire clk, input wire rst, input wire en, input wire [3:0] leds, output reg [31:0] errors);
    integer idx = 0, cnt = 0, edges = 0;
    reg [3:0] expected = 4'b0001;
    initial errors = 0;
    always @(posedge clk) begin
        edges = edges + 1;
        if (rst) begin idx = 0; cnt = 0; end
        else if (en) begin
            if (cnt == DIVIDER - 1) begin cnt = 0; idx = (idx + 1) % 4; end
            else cnt = cnt + 1;
        end
        expected = 4'b0001 << idx;
        #1;
        if (leds !== expected) begin
            errors = errors + 1;
            // Format: time <t> ns: <signal> expected <v>, got <v>. Keep going so the pattern over several mismatches is visible.
            $error("time %0d ns: leds expected %b, got %b (DIVIDER=%0d, edge=%0d, rst=%0b, en=%0b, step=%0d, divider count=%0d)",
                   $time - 1, expected, leds, DIVIDER, edges, rst, en, idx, cnt);
            if (errors >= 8) $fatal(1, "stopping after %0d mismatches", errors);
        end
    end
endmodule

module led_tb;
    reg clk = 0;
    always #5 clk = ~clk;
    reg rst = 1, en = 1;
    wire [3:0] leds1, leds2, leds5;
    wire [31:0] e1, e2, e5;
    led_pattern #(.DIVIDER(1)) dut1 (.clk(clk), .rst(rst), .en(en), .leds(leds1));
    led_pattern #(.DIVIDER(2)) dut2 (.clk(clk), .rst(rst), .en(en), .leds(leds2));
    led_pattern #(.DIVIDER(5)) dut5 (.clk(clk), .rst(rst), .en(en), .leds(leds5));
    led_checker #(.DIVIDER(1)) chk1 (clk, rst, en, leds1, e1);
    led_checker #(.DIVIDER(2)) chk2 (clk, rst, en, leds2, e2);
    led_checker #(.DIVIDER(5)) chk5 (clk, rst, en, leds5, e5);

    task drive(input bit reset, input bit enable, input integer cycles);
        @(negedge clk);
        rst = reset;
        en = enable;
        repeat (cycles) @(negedge clk);
    endtask

    initial begin
        drive(1, 1, 2);
        drive(0, 1, 45);      // more than two full wraps for every DIVIDER
        drive(0, 0, 7);       // enable low: hold
        drive(0, 1, 13);
        drive(1, 1, 1);       // reset during activity
        drive(0, 1, 9);
        drive(0, 0, 3);
        drive(1, 0, 3);       // reset with enable low
        drive(0, 0, 4);
        drive(0, 1, 50);
        drive(0, 1, 1);
        if (e1 + e2 + e5 > 0) $fatal(1, "%0d mismatches", e1 + e2 + e5);
        $display("PASS: led_pattern matches the reference for DIVIDER 1, 2 and 5");
        $finish;
    end
endmodule
