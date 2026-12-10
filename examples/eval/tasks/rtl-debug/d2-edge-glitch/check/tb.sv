// Unseen judge: thresholds 1, 2, 5 and 8, glitches of both polarities with random lengths, and random resets.
module tb;
    localparam int K = 4;
    logic clk = 0, rst = 1, din = 0;
    logic [K-1:0] dout;
    d2_edge_glitch #(.N(1)) u0(.clk(clk), .rst(rst), .din(din), .dout(dout[0]));
    d2_edge_glitch #(.N(2)) u1(.clk(clk), .rst(rst), .din(din), .dout(dout[1]));
    d2_edge_glitch #(.N(5)) u2(.clk(clk), .rst(rst), .din(din), .dout(dout[2]));
    d2_edge_glitch #(.N(8)) u3(.clk(clk), .rst(rst), .din(din), .dout(dout[3]));

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    int NN [K];
    int cm [K];
    logic om [K];
    logic [31:0] lfsr = 32'h7a3c91d5;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int hold = 0, errors = 0, k, n;

    initial begin
        NN[0] = 1; NN[1] = 2; NN[2] = 5; NN[3] = 8;
        for (k = 0; k < K; k++) begin cm[k] = 0; om[k] = 0; end
        tick();
        rst = 0;
        for (n = 0; n < 6000; n++) begin
            step32();
            if (hold == 0) begin din = ~din; hold = 1 + (lfsr[6:4] % 7); end
            hold = hold - 1;
            step32();
            rst = (lfsr[10:5] == 6'd0);
            tick();
            for (k = 0; k < K; k++) begin
                if (rst) begin cm[k] = 0; om[k] = 0; end
                else if (din != om[k]) begin
                    if (cm[k] == NN[k] - 1) begin om[k] = din; cm[k] = 0; end
                    else cm[k] = cm[k] + 1;
                end else cm[k] = 0;
                if (dout[k] !== om[k]) begin
                    if (errors < 8) $display("FAIL cycle %0d threshold %0d: dout expected %0d, got %0d", n + 1, NN[k], om[k], dout[k]);
                    errors++;
                end
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS d2-edge-glitch"); $finish;
    end
endmodule
