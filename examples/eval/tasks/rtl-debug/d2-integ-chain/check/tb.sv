// Unseen judge: the wrapper at four (W, S1, S2) settings with random data and random resets.
module d2_chain_chk #(
    parameter int W = 8,
    parameter int S1 = 3,
    parameter int S2 = 10
) (
    output int errors
);
    logic clk = 0, rst = 1;
    logic [W-1:0] d = 0, q;
    d2_integ_chain_top #(.W(W), .S1(S1), .S2(S2)) dut(.clk(clk), .rst(rst), .d(d), .q(q));

    logic [31:0] lfsr = 32'h4f1bbcdc + S1 + S2;
    logic [W-1:0] m1 = 0, m2 = 0;
    initial begin
        errors = 0;
        #2 clk = 1; #1; clk = 0; #1;
        for (int n = 0; n < 2500; n++) begin
            lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]};
            rst = lfsr[12:9] == 4'd0;
            d = lfsr[W+15:16];
            #2 clk = 1; #1; clk = 0; #1;
            m2 = rst ? '0 : m1 + S2;
            m1 = rst ? '0 : d + S1;
            if (q !== m2) begin
                if (errors < 4) $display("FAIL W=%0d S1=%0d S2=%0d cycle %0d: q expected %0d, got %0d", W, S1, S2, n, m2, q);
                errors++;
            end
        end
    end
endmodule

module tb;
    int e0, e1, e2, e3;
    d2_chain_chk #(.W(8), .S1(3), .S2(10)) c0(.errors(e0));
    d2_chain_chk #(.W(4), .S1(15), .S2(1)) c1(.errors(e1));
    d2_chain_chk #(.W(12), .S1(100), .S2(2000)) c2(.errors(e2));
    d2_chain_chk #(.W(6), .S1(0), .S2(63)) c3(.errors(e3));
    initial begin
        #100000;
        if (e0 + e1 + e2 + e3) $fatal(1, "FAIL %0d mismatches (%0d %0d %0d %0d)", e0 + e1 + e2 + e3, e0, e1, e2, e3);
        $display("PASS d2-integ-chain"); $finish;
    end
endmodule
