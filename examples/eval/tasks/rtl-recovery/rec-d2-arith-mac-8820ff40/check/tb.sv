// Unseen judge: widths 3, 6, 8 and 12 with full-scale operands, random operands and random clears.
module d2_mac_chk #(
    parameter int W = 8
) (
    output int errors
);
    logic clk = 0, clr = 1;
    logic [W-1:0] a = 0, b = 0;
    logic [2*W+3:0] acc;
    d2_arith_mac #(.W(W)) dut(.clk(clk), .clr(clr), .a(a), .b(b), .acc(acc));

    logic [31:0] lfsr = 32'h1d872b41 + W;
    longint total;
    initial begin
        errors = 0; total = 0;
        #2 clk = 1; #1; clk = 0; #1;
        for (int n = 0; n < 4000; n++) begin
            lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]};
            clr = lfsr[3:0] == 4'd0;
            case (lfsr[7:5])
                3'd0: begin a = '1; b = '1; end
                3'd1: begin a = '1; b = lfsr[W+8:9]; end
                3'd2: begin a = 1'b1 << (W - 1); b = 1'b1 << (W - 1); end
                default: begin a = lfsr[W+8:9]; b = lfsr[W+19:20]; end
            endcase
            #2 clk = 1; #1; clk = 0; #1;
            if (clr) total = 0;
            else total = total + a * b;
            if (acc !== total[2*W+3:0]) begin
                if (errors < 4) $display("FAIL W=%0d cycle %0d: acc expected %0d, got %0d (a=%0d b=%0d)", W, n, total[2*W+3:0], acc, a, b);
                errors++;
            end
        end
    end
endmodule

module tb;
    int e3, e6, e8, e12;
    d2_mac_chk #(.W(3)) c3(.errors(e3));
    d2_mac_chk #(.W(6)) c6(.errors(e6));
    d2_mac_chk #(.W(8)) c8(.errors(e8));
    d2_mac_chk #(.W(12)) c12(.errors(e12));
    initial begin
        #100000;
        if (e3 + e6 + e8 + e12) $fatal(1, "FAIL %0d mismatches (W3=%0d W6=%0d W8=%0d W12=%0d)", e3 + e6 + e8 + e12, e3, e6, e8, e12);
        $display("PASS d2-arith-mac"); $finish;
    end
endmodule
