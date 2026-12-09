// Unseen judge: the wrapper at five (W, DIV) combinations with random enable and reset.
module d2_wrap_chk #(
    parameter int W = 8,
    parameter int DIV = 4
) (
    output int errors
);
    logic clk = 0, rst = 1, en = 0;
    logic [W-1:0] count;
    logic tick;
    d2_cnt_top #(.W(W), .DIV(DIV)) dut(.clk(clk), .rst(rst), .en(en), .count(count), .tick(tick));

    logic [31:0] lfsr = 32'h77aa55 + DIV;
    int mcount = 0, mphase = 0;
    logic mtick;
    initial begin
        errors = 0;
        #2 clk = 1; #1; clk = 0; #1;
        rst = 0;
        for (int n = 0; n < 2500; n++) begin
            lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]};
            en = lfsr[2:0] != 3'd0;
            rst = lfsr[12:8] == 5'd0;
            #1;
            if (count !== mcount[W-1:0] || tick !== (en && mphase == DIV - 1)) begin
                if (errors < 4) $display("FAIL W=%0d DIV=%0d cycle %0d: count expected %0d got %0d, tick expected %0d got %0d", W, DIV, n, mcount[W-1:0], count, en && mphase == DIV - 1, tick);
                errors++;
            end
            #1 clk = 1; #1; clk = 0; #1;
            if (rst) begin mcount = 0; mphase = 0; end
            else if (en) begin
                mcount = mcount + 1;
                mphase = (mphase == DIV - 1) ? 0 : mphase + 1;
            end
        end
    end
endmodule

module tb;
    int e0, e1, e2, e3, e4;
    d2_wrap_chk #(.W(8), .DIV(4)) c0(.errors(e0));
    d2_wrap_chk #(.W(8), .DIV(1)) c1(.errors(e1));
    d2_wrap_chk #(.W(5), .DIV(3)) c2(.errors(e2));
    d2_wrap_chk #(.W(12), .DIV(7)) c3(.errors(e3));
    d2_wrap_chk #(.W(3), .DIV(2)) c4(.errors(e4));
    initial begin
        #200000;
        if (e0 + e1 + e2 + e3 + e4) $fatal(1, "FAIL %0d mismatches (%0d %0d %0d %0d %0d)", e0 + e1 + e2 + e3 + e4, e0, e1, e2, e3, e4);
        $display("PASS d2-integration"); $finish;
    end
endmodule
