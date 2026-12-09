// Unseen judge: thresholds 1, 2, 4, 7 and 12, random run lengths and resets.
module tb;
    localparam int K = 5;
    int TH [K];
    logic clk = 0;
    logic rst = 1, din = 0;
    logic [K-1:0] level;
    genvar g;
    generate
        for (g = 0; g < K; g++) begin : u
            d2_edge_timing #(.THRESH(g == 0 ? 1 : g == 1 ? 2 : g == 2 ? 4 : g == 3 ? 7 : 12)) dut(.clk(clk), .rst(rst), .din(din), .level(level[g]));
        end
    endgenerate

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    int run [K];
    logic exp [K];
    logic [31:0] lfsr = 32'hace1f00d;
    int hold = 0, errors = 0, k, n;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    initial begin
        TH[0] = 1; TH[1] = 2; TH[2] = 4; TH[3] = 7; TH[4] = 12;
        for (k = 0; k < K; k++) begin run[k] = 0; exp[k] = 0; end
        tick();
        rst = 0;
        for (n = 0; n < 4000; n++) begin
            step32();
            if (hold == 0) begin din = ~din; hold = 1 + (lfsr[7:4] % 15); end
            hold = hold - 1;
            step32();
            rst = (lfsr[9:5] == 5'd0);
            tick();
            for (k = 0; k < K; k++) begin
                if (rst || !din) begin run[k] = 0; exp[k] = 0; end
                else begin
                    if (run[k] < 15) run[k] = run[k] + 1;
                    exp[k] = (run[k] >= TH[k]);
                end
                if (level[k] !== exp[k]) begin
                    if (errors < 8) $display("FAIL cycle %0d threshold %0d: level expected %0d, got %0d", n + 1, TH[k], exp[k], level[k]);
                    errors++;
                end
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS d2-edge-timing"); $finish;
    end
endmodule
