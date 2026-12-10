// Unseen judge: widths 2, 5 and 8 exhaustive; 13 and 16 with boundary values and random pairs.
module d2_smax_chk #(
    parameter int W = 8,
    parameter bit EXHAUSTIVE = 1
) (
    output int errors
);
    logic clk = 0;
    logic signed [W-1:0] a = 0, b = 0;
    logic signed [W-1:0] y;
    d2_arith_smax #(.W(W)) dut(.clk(clk), .a(a), .b(b), .y(y));

    longint lo, hi;
    logic [31:0] lfsr = 32'h6d2b79f5;

    task check(input longint x, input longint z);
        longint e;
        a = x[W-1:0]; b = z[W-1:0];
        #2 clk = 1; #1; clk = 0; #1;
        e = x > z ? x : z;
        if (y !== e[W-1:0]) begin
            if (errors < 4) $display("FAIL W=%0d: max(%0d, %0d) expected %0d, got %0d", W, x, z, e, y);
            errors++;
        end
    endtask

    initial begin
        errors = 0;
        hi = (64'd1 << (W - 1)) - 1;
        lo = -(64'd1 << (W - 1));
        if (EXHAUSTIVE) begin
            for (longint x = lo; x <= hi; x++) for (longint z = lo; z <= hi; z++) check(x, z);
        end else begin
            longint edge_v [8];
            edge_v[0] = lo; edge_v[1] = lo + 1; edge_v[2] = -1; edge_v[3] = 0; edge_v[4] = 1; edge_v[5] = hi - 1; edge_v[6] = hi; edge_v[7] = hi / 2;
            for (int p = 0; p < 8; p++) for (int q = 0; q < 8; q++) check(edge_v[p], edge_v[q]);
            for (int j = 0; j < 3000; j++) begin
                lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]};
                check($signed(lfsr[W-1:0]), $signed(lfsr[W+15:16]));
            end
        end
    end
endmodule

module tb;
    int e2, e5, e8, e13, e16;
    d2_smax_chk #(.W(2), .EXHAUSTIVE(1)) c2(.errors(e2));
    d2_smax_chk #(.W(5), .EXHAUSTIVE(1)) c5(.errors(e5));
    d2_smax_chk #(.W(8), .EXHAUSTIVE(1)) c8(.errors(e8));
    d2_smax_chk #(.W(13), .EXHAUSTIVE(0)) c13(.errors(e13));
    d2_smax_chk #(.W(16), .EXHAUSTIVE(0)) c16(.errors(e16));
    initial begin
        #2000000;
        if (e2 + e5 + e8 + e13 + e16) $fatal(1, "FAIL %0d mismatches (W2=%0d W5=%0d W8=%0d W13=%0d W16=%0d)", e2 + e5 + e8 + e13 + e16, e2, e5, e8, e13, e16);
        $display("PASS d2-arith-smax"); $finish;
    end
endmodule
