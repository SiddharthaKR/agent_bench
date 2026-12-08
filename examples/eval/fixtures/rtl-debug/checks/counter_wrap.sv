module public_repro;
    reg clk = 0, rst = 1, en = 1;
    wire [3:0] count;
    wire wrap;
    counter_wrap #(.N(5)) dut(clk, rst, en, count, wrap);

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        tick();
        rst = 0;
        repeat (4) tick();
        if (count !== 4 || wrap !== 1) $fatal(1, "Missing terminal-count wrap");
        tick();
        if (count !== 0) $fatal(1, "Count did not roll over");
        en = 0;
        tick();
        if (count !== 0 || wrap !== 0) $fatal(1, "Disabled counter changed state");
        $display("PASS"); $finish;
    end
endmodule
