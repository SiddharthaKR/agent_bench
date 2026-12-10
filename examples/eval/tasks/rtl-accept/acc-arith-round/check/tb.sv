// Unseen judge: exhaustive 8-bit inputs for two shifts, exhaustive 4-bit inputs, random and extreme 11-bit inputs.
module tb;
    logic clk = 0;
    logic signed [7:0] a8 = 0, a8b = 0;
    logic signed [3:0] a4 = 0;
    logic signed [10:0] a11 = 0;
    wire signed [7:0] y8, y8b;
    wire signed [3:0] y4;
    wire signed [10:0] y11;
    acc_arith_round #(.W(8), .K(2)) d8(.clk(clk), .a(a8), .y(y8));
    acc_arith_round #(.W(8), .K(5)) d8b(.clk(clk), .a(a8b), .y(y8b));
    acc_arith_round #(.W(4), .K(1)) d4(.clk(clk), .a(a4), .y(y4));
    acc_arith_round #(.W(11), .K(3)) d11(.clk(clk), .a(a11), .y(y11));
    task tick; #2 clk = 1; #1; clk = 0; #1; endtask
    logic [31:0] lfsr = 32'h5eed1234;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, n;
    logic signed [7:0] e8, e8b;
    logic signed [3:0] e4;
    logic signed [10:0] e11;

    initial begin
        for (n = 0; n < 4096; n++) begin
            step32();
            a8 = (n < 256) ? n - 128 : lfsr[7:0];
            a8b = (n < 256) ? 127 - n : lfsr[15:8];
            a4 = (n < 16) ? n - 8 : lfsr[19:16];
            a11 = (n == 1000) ? 11'h3ff : (n == 1001) ? 11'h400 : lfsr[30:20];
            tick();
            e8 = (a8 + 2) >>> 2;
            e8b = (a8b + 16) >>> 5;
            e4 = (a4 + 1) >>> 1;
            e11 = (a11 + 4) >>> 3;
            if (y8 !== e8 || y8b !== e8b || y4 !== e4 || y11 !== e11) begin
                if (errors < 8) $display("FAIL step %0d: a8=%0d y8 %0d/%0d, a8b=%0d y8b %0d/%0d, a4=%0d y4 %0d/%0d, a11=%0d y11 %0d/%0d", n, a8, y8, e8, a8b, y8b, e8b, a4, y4, e4, a11, y11, e11);
                errors++;
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS acc-arith-round"); $finish;
    end
endmodule
