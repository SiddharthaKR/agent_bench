module tb;
    reg clk = 0, rst = 0, trigger = 0;
    wire one, five;
    integer one_remaining = 0, five_remaining = 0;
    pulse_stretcher #(.HOLD_CYCLES(1)) first(clk, rst, trigger, one);
    pulse_stretcher #(.HOLD_CYCLES(5)) second(clk, rst, trigger, five);

    task tick(input reset_value, input trigger_value);
        rst = reset_value; trigger = trigger_value;
        #2 clk = 1;
        if (rst) begin one_remaining = 0; five_remaining = 0; end
        else if (trigger) begin one_remaining = 1; five_remaining = 5; end
        else begin
            if (one_remaining != 0) one_remaining = one_remaining - 1;
            if (five_remaining != 0) five_remaining = five_remaining - 1;
        end
        #1;
        if (one !== (one_remaining != 0) || five !== (five_remaining != 0))
            $fatal(1, "Incorrect pulse duration with HOLD_CYCLES=1 or 5");
        clk = 0; #1;
    endtask

    initial begin
        tick(1, 0);
        for (integer i = 0; i < 80; i++) tick(i % 19 == 0, i % 11 == 1 || i % 11 == 2 || i % 11 == 5);
        repeat (6) tick(0, 0);
        $display("PASS"); $finish;
    end
endmodule
