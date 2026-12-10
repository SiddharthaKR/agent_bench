// Unseen judge: exhaustive operands for W=2 and W=5, extremes and random operands for W=8.
module tb;
    logic clk = 0;
    logic signed [1:0] a2 = 0;  logic [1:0] b2 = 0;  wire signed [3:0] p2;
    logic signed [4:0] a5 = 0;  logic [4:0] b5 = 0;  wire signed [9:0] p5;
    logic signed [7:0] a8 = 0;  logic [7:0] b8 = 0;  wire signed [15:0] p8;
    acc_arith_smul #(.W(2)) d2(.clk(clk), .a(a2), .b(b2), .p(p2));
    acc_arith_smul #(.W(5)) d5(.clk(clk), .a(a5), .b(b5), .p(p5));
    acc_arith_smul #(.W(8)) d8(.clk(clk), .a(a8), .b(b8), .p(p8));
    task tick; #2 clk = 1; #1; clk = 0; #1; endtask
    logic [31:0] lfsr = 32'h5eed1234;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, n, x, y, e;

    initial begin
        for (n = 0; n < 1024; n++) begin
            step32();
            a5 = n[9:5]; b5 = n[4:0];
            a2 = n[3:2]; b2 = n[1:0];
            a8 = (n == 0) ? 8'h80 : (n == 1) ? 8'h7f : (n == 2) ? 8'hff : lfsr[7:0];
            b8 = (n < 3) ? 8'hff : lfsr[15:8];
            tick();
            x = a2; y = b2; e = x * y;
            if (p2 !== e[3:0]) begin if (errors < 8) $display("FAIL W=2 a=%0d b=%0d: p expected %0d, got %0d", x, y, e, p2); errors++; end
            x = a5; y = b5; e = x * y;
            if (p5 !== e[9:0]) begin if (errors < 8) $display("FAIL W=5 a=%0d b=%0d: p expected %0d, got %0d", x, y, e, p5); errors++; end
            x = a8; y = b8; e = x * y;
            if (p8 !== e[15:0]) begin if (errors < 8) $display("FAIL W=8 a=%0d b=%0d: p expected %0d, got %0d", x, y, e, p8); errors++; end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS acc-arith-smul"); $finish;
    end
endmodule
