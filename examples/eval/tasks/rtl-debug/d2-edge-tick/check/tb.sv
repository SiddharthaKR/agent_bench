// Unseen judge: periods 1, 2, 4 and 7, enable dropped at every phase of the count, random resets.
module tb;
    localparam int K = 4;
    logic clk = 0, rst = 1, en = 0;
    logic [K-1:0] tick_o;
    d2_edge_tick #(.PERIOD(1)) u0(.clk(clk), .rst(rst), .en(en), .tick(tick_o[0]));
    d2_edge_tick #(.PERIOD(2)) u1(.clk(clk), .rst(rst), .en(en), .tick(tick_o[1]));
    d2_edge_tick #(.PERIOD(4)) u2(.clk(clk), .rst(rst), .en(en), .tick(tick_o[2]));
    d2_edge_tick #(.PERIOD(7)) u3(.clk(clk), .rst(rst), .en(en), .tick(tick_o[3]));

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    int PP [K];
    int cm [K];
    logic tm [K];
    logic [31:0] lfsr = 32'h3141592f;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int hold = 0, errors = 0, k, n;

    initial begin
        PP[0] = 1; PP[1] = 2; PP[2] = 4; PP[3] = 7;
        for (k = 0; k < K; k++) begin cm[k] = 0; tm[k] = 0; end
        tick();
        rst = 0;
        for (n = 0; n < 6000; n++) begin
            step32();
            if (hold == 0) begin en = ~en; hold = 1 + (lfsr[6:4] % 8); end
            hold = hold - 1;
            step32();
            rst = (lfsr[11:6] == 6'd0);
            tick();
            for (k = 0; k < K; k++) begin
                if (rst) begin cm[k] = 0; tm[k] = 0; end
                else if (!en) begin tm[k] = 0; cm[k] = 0; end
                else if (cm[k] == PP[k] - 1) begin cm[k] = 0; tm[k] = 1; end
                else begin cm[k] = cm[k] + 1; tm[k] = 0; end
                if (tick_o[k] !== tm[k]) begin
                    if (errors < 8) $display("FAIL cycle %0d period %0d: tick expected %0d, got %0d", n + 1, PP[k], tm[k], tick_o[k]);
                    errors++;
                end
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS d2-edge-tick"); $finish;
    end
endmodule
