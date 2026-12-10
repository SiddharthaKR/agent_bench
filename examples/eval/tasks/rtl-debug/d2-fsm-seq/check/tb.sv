// Unseen judge: every 10-bit stream from reset, then a long random stream with sparse resets.
module tb;
    logic clk = 0, rst = 1, bit_in = 0;
    logic hit;
    d2_fsm_seq dut(clk, rst, bit_in, hit);

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    int errors = 0, n = 0;
    logic [3:0] hist = 4'b0;
    logic [31:0] lfsr = 32'h13579bdf;

    task cycle(input logic r, input logic b);
        rst = r; bit_in = b;
        tick();
        hist = r ? 4'b0 : {hist[2:0], b};
        if (hit !== (hist == 4'b1011)) begin
            if (errors < 8) $display("FAIL cycle %0d: hit expected %0d got %0d (history %b)", n, hist == 4'b1011, hit, hist);
            errors++;
        end
        n++;
    endtask

    initial begin
        tick();
        for (int s = 0; s < 1024; s++) begin
            cycle(1, 0);
            for (int k = 0; k < 10; k++) cycle(0, s[k]);
        end
        for (int j = 0; j < 8000; j++) begin
            lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]};
            cycle(lfsr[12:8] == 5'd0, lfsr[0] ^ lfsr[5]);
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS d2-fsm-seq"); $finish;
    end
endmodule
