// Unseen judge: resets at every group phase, with enable high or low, back-to-back resets and random streams.
module tb;
    logic clk = 0, rst = 1, en = 0;
    logic [7:0] din = 0;
    logic [9:0] result;
    logic done;
    d2_reset_sum dut(clk, rst, en, din, result, done);

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    int msum = 0, mcnt = 0, errors = 0, n;
    logic [9:0] mres = 0;
    logic mdone = 0;
    logic [31:0] lfsr = 32'h1badcafe;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    task cycle(input logic r, input logic e, input logic [7:0] d);
        rst = r; en = e; din = d;
        tick();
        mdone = 0;
        if (r) begin msum = 0; mcnt = 0; mres = 0; end
        else if (e) begin
            if (mcnt == 3) begin mres = msum + d; msum = 0; mcnt = 0; mdone = 1; end
            else begin msum = msum + d; mcnt = mcnt + 1; end
        end
        if (result !== mres || done !== mdone) begin
            if (errors < 8) $display("FAIL cycle %0d: result expected %0d got %0d, done expected %0d got %0d", n, mres, result, mdone, done);
            errors++;
        end
        n++;
    endtask

    int phase, extra;
    initial begin
        n = 0;
        cycle(1, 0, 0);
        // Reset after 0..3 samples, with enable high or low on the reset cycle, then a full group.
        for (phase = 0; phase < 4; phase++) for (extra = 0; extra < 2; extra++) begin
            for (int j = 0; j < phase; j++) cycle(0, 1, 8'd30 + j);
            cycle(1, extra[0], 8'd99);
            for (int j = 0; j < 4; j++) cycle(0, 1, 8'd1 + j);
            cycle(0, 0, 0);
        end
        // Reset on the cycle the fourth sample arrives and right after a completed group.
        for (int j = 0; j < 3; j++) cycle(0, 1, 8'd200);
        cycle(1, 1, 8'd200);
        for (int j = 0; j < 4; j++) cycle(0, 1, 8'd5);
        cycle(1, 1, 8'd7); cycle(1, 1, 8'd7);
        for (int j = 0; j < 5; j++) cycle(0, 1, 8'd250);
        // Random stream with occasional resets.
        for (int j = 0; j < 4000; j++) begin
            step32();
            cycle(lfsr[10:7] == 4'd0, lfsr[3:2] != 2'd0, lfsr[19:12]);
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS d2-reset"); $finish;
    end
endmodule
