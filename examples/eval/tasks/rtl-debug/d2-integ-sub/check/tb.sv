// Unseen judge: the wrapper at widths 3, 8, 12 and 16 with boundary pairs and random operands.
module d2_sub_chk #(
    parameter int W = 8
) (
    output int errors
);
    logic clk = 0;
    logic [W-1:0] a = 0, b = 0, diff;
    logic lt;
    d2_integ_sub_top #(.W(W)) dut(.clk(clk), .a(a), .b(b), .diff(diff), .lt(lt));

    logic [31:0] lfsr = 32'h7e57c0de + W;
    logic [W-1:0] ed;
    initial begin
        errors = 0;
        for (int n = 0; n < 3000; n++) begin
            lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]};
            case (n % 6)
                0: begin a = '0; b = lfsr[W-1:0]; end
                1: begin a = '1; b = lfsr[W-1:0]; end
                2: begin a = lfsr[W-1:0]; b = a; end
                default: begin a = lfsr[W-1:0]; b = lfsr[W+15:16]; end
            endcase
            #2 clk = 1; #1; clk = 0; #1;
            ed = a - b;
            if (diff !== ed || lt !== (a < b)) begin
                if (errors < 4) $display("FAIL W=%0d cycle %0d: a=%0d b=%0d diff expected %0d got %0d, lt expected %0d got %0d", W, n, a, b, ed, diff, a < b, lt);
                errors++;
            end
        end
    end
endmodule

module tb;
    int e3, e8, e12, e16;
    d2_sub_chk #(.W(3)) c3(.errors(e3));
    d2_sub_chk #(.W(8)) c8(.errors(e8));
    d2_sub_chk #(.W(12)) c12(.errors(e12));
    d2_sub_chk #(.W(16)) c16(.errors(e16));
    initial begin
        #100000;
        if (e3 + e8 + e12 + e16) $fatal(1, "FAIL %0d mismatches (W3=%0d W8=%0d W12=%0d W16=%0d)", e3 + e8 + e12 + e16, e3, e8, e12, e16);
        $display("PASS d2-integ-sub"); $finish;
    end
endmodule
