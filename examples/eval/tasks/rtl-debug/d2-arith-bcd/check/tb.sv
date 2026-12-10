// Unseen judge: every legal (a, b, cin) combination in two different orders, plus random back-to-back digits.
module tb;
    logic clk = 0, cin = 0;
    logic [3:0] a = 0, b = 0;
    logic [3:0] sum;
    logic cout;
    d2_arith_bcd dut(.clk(clk), .a(a), .b(b), .cin(cin), .sum(sum), .cout(cout));

    int errors = 0, n = 0;
    logic [31:0] lfsr = 32'h0f1e2d3c;

    task check(input int x, input int y, input int c);
        int t;
        a = x; b = y; cin = c;
        #2 clk = 1; #1; clk = 0; #1;
        t = x + y + c;
        if (sum !== (t > 9 ? t - 10 : t) || cout !== (t > 9)) begin
            if (errors < 6) $display("FAIL cycle %0d: %0d + %0d + %0d expected sum %0d cout %0d, got sum %0d cout %0d", n, x, y, c, t > 9 ? t - 10 : t, t > 9, sum, cout);
            errors++;
        end
        n++;
    endtask

    initial begin
        for (int x = 0; x < 10; x++) for (int y = 0; y < 10; y++) for (int c = 0; c < 2; c++) check(x, y, c);
        for (int c = 1; c >= 0; c--) for (int y = 9; y >= 0; y--) for (int x = 9; x >= 0; x--) check(x, y, c);
        for (int j = 0; j < 2000; j++) begin
            lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]};
            check(lfsr[7:0] % 10, lfsr[15:8] % 10, lfsr[16]);
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS d2-arith-bcd"); $finish;
    end
endmodule
