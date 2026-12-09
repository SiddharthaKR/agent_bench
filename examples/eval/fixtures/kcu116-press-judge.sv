`timescale 1ns/1ps
module press_scoreboard #(parameter integer N = 3) (
    input wire clk, enable, reset, button,
    input wire [3:0] observed
);
    reg [N-1:0] samples = 0;
    reg accepted = 0;
    reg [3:0] expected = 0;
    always @(posedge clk) begin
        if (reset) begin
            samples = 0;
            accepted = 0;
            expected = 0;
        end else begin
            samples = (samples << 1) | button;
            if (&samples && !accepted) begin
                accepted = 1;
                if (expected < 15) expected = expected + 1;
            end
            if (!(|samples)) accepted = 0;
        end
        #1;
        if (enable && observed !== expected)
            $fatal(1, "%m N=%0d expected %0d, got %0d", N, expected, observed);
    end
endmodule

module IBUFDS(input wire I, IB, output wire O);
    assign O = I;
endmodule

module kcu116_press_judge;
    reg clock = 0;
    always #5 clock = ~clock;
    reg reset = 1, button = 0, judge_board = 0;
    wire [3:0] leds;
    reg [1:0] delayed_reset = 0, delayed_button = 0;
    always @(posedge clock) begin
        delayed_reset <= {delayed_reset[0], reset};
        delayed_button <= {delayed_button[0], button};
    end
    kcu116_press_counter #(.STABLE_CYCLES(4)) board (
        .clk_p(clock), .clk_n(~clock), .reset_sw(reset), .button(button), .led(leds)
    );
    press_scoreboard #(.N(4)) board_score (clock, judge_board, delayed_reset[1], delayed_button[1], leds);

    genvar i;
    generate for (i = 0; i < 4; i = i + 1) begin : core_checks
        localparam integer N = i * 2 + 1;
        wire [3:0] count;
        press_counter #(.STABLE_CYCLES(N)) dut (clock, reset, button, count);
        press_scoreboard #(.N(N)) core_score (clock, 1'b1, reset, button, count);
    end endgenerate

    reg [15:0] prng = 16'h32bf;
    integer trials;
    integer transitions;
    task drive(input bit new_reset, input bit new_button, input integer cycles);
        @(negedge clock);
        reset = new_reset;
        button = new_button;
        repeat (cycles) @(posedge clock);
        #2;
    endtask
    initial begin
        drive(1, 0, 8);
        judge_board = 1;
        drive(1, 1, 4);
        drive(0, 1, 11);
        for (transitions = 0; transitions < 22; transitions = transitions + 1) begin
            drive(0, 0, 9);
            drive(0, 1, 13);
        end
        for (trials = 0; trials < 240; trials = trials + 1) begin
            prng = {prng[14:0], prng[15] ^ prng[13] ^ prng[12] ^ prng[10]};
            drive(trials % 29 == 0, prng[5], 1 + prng[3:0]);
        end
        drive(1, 1, 5);
        drive(0, 1, 20);
        $display("INDEPENDENT_KCU116_PASS thresholds=1,3,5,7 board_threshold=4 random_segments=%0d", trials);
        $finish;
    end
endmodule
