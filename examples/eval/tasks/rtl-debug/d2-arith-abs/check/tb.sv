// Unseen judge: widths 2, 5, 8 and 12 exhaustive; 16 with boundary values and random inputs.
module d2_abs_chk #(
    parameter int W = 8,
    parameter bit EXHAUSTIVE = 1
) (
    output int errors
);
    logic clk = 0;
    logic signed [W-1:0] a = 0;
    logic signed [W-1:0] y;
    d2_arith_abs #(.W(W)) dut(.clk(clk), .a(a), .y(y));

    longint lo, hi;
    logic [31:0] lfsr = 32'h3c6ef372;

    task check(input longint x);
        longint e;
        a = x[W-1:0];
        #2 clk = 1; #1; clk = 0; #1;
        e = x < 0 ? -x : x;
        if (e > hi) e = hi;
        if (y !== e[W-1:0]) begin
            if (errors < 4) $display("FAIL W=%0d: abs(%0d) expected %0d, got %0d", W, x, e, y);
            errors++;
        end
    endtask

    initial begin
        errors = 0;
        hi = (64'd1 << (W - 1)) - 1;
        lo = -(64'd1 << (W - 1));
        if (EXHAUSTIVE) begin
            for (longint x = lo; x <= hi; x++) check(x);
        end else begin
            check(lo); check(lo + 1); check(-1); check(0); check(1); check(hi - 1); check(hi);
            for (int j = 0; j < 3000; j++) begin
                lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]};
                check($signed(lfsr[W-1:0]));
            end
        end
    end
endmodule

module tb;
    int e2, e5, e8, e12, e16;
    d2_abs_chk #(.W(2), .EXHAUSTIVE(1)) c2(.errors(e2));
    d2_abs_chk #(.W(5), .EXHAUSTIVE(1)) c5(.errors(e5));
    d2_abs_chk #(.W(8), .EXHAUSTIVE(1)) c8(.errors(e8));
    d2_abs_chk #(.W(12), .EXHAUSTIVE(1)) c12(.errors(e12));
    d2_abs_chk #(.W(16), .EXHAUSTIVE(0)) c16(.errors(e16));
    initial begin
        #200000;
        if (e2 + e5 + e8 + e12 + e16) $fatal(1, "FAIL %0d mismatches (W2=%0d W5=%0d W8=%0d W12=%0d W16=%0d)", e2 + e5 + e8 + e12 + e16, e2, e5, e8, e12, e16);
        $display("PASS d2-arith-abs"); $finish;
    end
endmodule
