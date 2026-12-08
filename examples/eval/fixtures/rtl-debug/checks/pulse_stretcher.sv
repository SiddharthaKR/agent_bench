module public_repro;
    reg clk = 0, rst = 0, trigger = 0;
    wire active;
    pulse_stretcher #(.HOLD_CYCLES(3)) dut(clk, rst, trigger, active);

    task tick(input reset_value, input trigger_value, input expected);
        rst = reset_value; trigger = trigger_value;
        #2 clk = 1; #1;
        if (active !== expected) $fatal(1, "Pulse stretcher output did not match expected duration");
        clk = 0; #1;
    endtask

    initial begin
        tick(1, 0, 0);
        tick(0, 1, 1);
        tick(0, 0, 1);
        tick(0, 1, 1);
        tick(0, 0, 1);
        tick(0, 0, 1);
        tick(0, 0, 0);
        tick(0, 1, 1);
        tick(1, 1, 0);
        $display("PASS"); $finish;
    end
endmodule
