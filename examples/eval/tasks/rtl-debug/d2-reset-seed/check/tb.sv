// Unseen judge: four seeds other than the public one, random enable and random resets.
module tb;
    localparam int K = 4;
    logic clk = 0, rst = 1, en = 0;
    logic [7:0] q [K];
    d2_reset_seed #(.SEED(8'h01)) u0(.clk(clk), .rst(rst), .en(en), .q(q[0]));
    d2_reset_seed #(.SEED(8'h3C)) u1(.clk(clk), .rst(rst), .en(en), .q(q[1]));
    d2_reset_seed #(.SEED(8'hF0)) u2(.clk(clk), .rst(rst), .en(en), .q(q[2]));
    d2_reset_seed #(.SEED(8'h80)) u3(.clk(clk), .rst(rst), .en(en), .q(q[3]));

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    logic [7:0] seed [K];
    logic [7:0] qm [K];
    logic [31:0] lfsr = 32'h6c078965;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, k, n;

    initial begin
        seed[0] = 8'h01; seed[1] = 8'h3C; seed[2] = 8'hF0; seed[3] = 8'h80;
        for (k = 0; k < K; k++) qm[k] = seed[k];
        tick();
        rst = 0;
        for (n = 0; n < 4000; n++) begin
            step32();
            en = (lfsr[1:0] != 2'd0);
            rst = (lfsr[9:5] == 5'd0);
            tick();
            for (k = 0; k < K; k++) begin
                if (rst) qm[k] = seed[k];
                else if (en) qm[k] = {qm[k][6:0], qm[k][7] ^ qm[k][5] ^ qm[k][4] ^ qm[k][3]};
                if (q[k] !== qm[k]) begin
                    if (errors < 8) $display("FAIL cycle %0d seed %0d: q expected %0d, got %0d", n + 1, seed[k], qm[k], q[k]);
                    errors++;
                end
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS d2-reset-seed"); $finish;
    end
endmodule
