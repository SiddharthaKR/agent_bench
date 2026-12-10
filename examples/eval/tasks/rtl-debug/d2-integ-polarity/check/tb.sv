// Unseen judge: the wrapper at widths 4, 8 and 13 with random enables and resets, including resets while enabled.
module d2_pol_chk #(
    parameter int W = 8
) (
    output int errors
);
    logic clk = 0, rst_n = 0, en = 0;
    logic [W-1:0] din = 0, total;
    d2_integ_polarity_top #(.W(W)) dut(.clk(clk), .rst_n(rst_n), .en(en), .din(din), .total(total));

    logic [31:0] lfsr = 32'h2b7e1516 + W;
    logic [W-1:0] m = 0;
    initial begin
        errors = 0;
        #2 clk = 1; #1; clk = 0; #1;
        for (int n = 0; n < 4000; n++) begin
            lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]};
            rst_n = lfsr[13:9] != 5'd0;
            en = lfsr[1:0] != 2'd0;
            din = lfsr[W+15:16];
            #2 clk = 1; #1; clk = 0; #1;
            if (!rst_n) m = '0;
            else if (en) m = m + din;
            if (total !== m) begin
                if (errors < 4) $display("FAIL W=%0d cycle %0d: total expected %0d, got %0d (rst_n=%0d en=%0d)", W, n, m, total, rst_n, en);
                errors++;
            end
        end
    end
endmodule

module tb;
    int e4, e8, e13;
    d2_pol_chk #(.W(4)) c4(.errors(e4));
    d2_pol_chk #(.W(8)) c8(.errors(e8));
    d2_pol_chk #(.W(13)) c13(.errors(e13));
    initial begin
        #100000;
        if (e4 + e8 + e13) $fatal(1, "FAIL %0d mismatches (W4=%0d W8=%0d W13=%0d)", e4 + e8 + e13, e4, e8, e13);
        $display("PASS d2-integ-polarity"); $finish;
    end
endmodule
