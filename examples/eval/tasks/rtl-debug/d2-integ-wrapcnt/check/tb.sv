// Unseen judge: the wrapper at six (W, LIMIT) combinations with random enable and reset.
module d2_wrapcnt_chk #(
    parameter int W = 8,
    parameter int LIMIT = 10
) (
    output int errors
);
    logic clk = 0, rst = 1, en = 0;
    logic [W-1:0] count;
    logic wrap;
    d2_integ_wrapcnt_top #(.W(W), .LIMIT(LIMIT)) dut(.clk(clk), .rst(rst), .en(en), .count(count), .wrap(wrap));

    logic [31:0] lfsr = 32'h3141592 + LIMIT;
    int m = 0;
    initial begin
        errors = 0;
        #2 clk = 1; #1; clk = 0; #1;
        rst = 0;
        for (int n = 0; n < 3000; n++) begin
            lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]};
            en = lfsr[2:0] != 3'd0;
            rst = lfsr[13:9] == 5'd0;
            #1;
            if (count !== m[W-1:0] || wrap !== (m == LIMIT - 1)) begin
                if (errors < 4) $display("FAIL W=%0d LIMIT=%0d cycle %0d: count expected %0d got %0d, wrap expected %0d got %0d", W, LIMIT, n, m, count, m == LIMIT - 1, wrap);
                errors++;
            end
            #1 clk = 1; #1; clk = 0; #1;
            if (rst) m = 0;
            else if (en) m = (m == LIMIT - 1) ? 0 : m + 1;
        end
    end
endmodule

module tb;
    int e0, e1, e2, e3, e4, e5;
    d2_wrapcnt_chk #(.W(8), .LIMIT(5)) c0(.errors(e0));
    d2_wrapcnt_chk #(.W(4), .LIMIT(10)) c1(.errors(e1));
    d2_wrapcnt_chk #(.W(6), .LIMIT(40)) c2(.errors(e2));
    d2_wrapcnt_chk #(.W(5), .LIMIT(2)) c3(.errors(e3));
    d2_wrapcnt_chk #(.W(3), .LIMIT(8)) c4(.errors(e4));
    d2_wrapcnt_chk #(.W(9), .LIMIT(300)) c5(.errors(e5));
    initial begin
        #200000;
        if (e0 + e1 + e2 + e3 + e4 + e5) $fatal(1, "FAIL %0d mismatches (%0d %0d %0d %0d %0d %0d)", e0 + e1 + e2 + e3 + e4 + e5, e0, e1, e2, e3, e4, e5);
        $display("PASS d2-integ-wrapcnt"); $finish;
    end
endmodule
