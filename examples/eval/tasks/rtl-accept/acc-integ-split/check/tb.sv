// Unseen judge: widths 4, 8 and 12 with random operands and wrap-around cases.
module tb;
    logic clk = 0;
    logic [3:0] a4 = 0, b4 = 0;   wire [3:0] s4, d4;
    logic [7:0] a8 = 0, b8 = 0;   wire [7:0] s8, d8;
    logic [11:0] a12 = 0, b12 = 0; wire [11:0] s12, d12;
    acc_integ_split_top #(.W(4)) u4(.clk(clk), .a(a4), .b(b4), .sum(s4), .diff(d4));
    acc_integ_split_top #(.W(8)) u8(.clk(clk), .a(a8), .b(b8), .sum(s8), .diff(d8));
    acc_integ_split_top #(.W(12)) u12(.clk(clk), .a(a12), .b(b12), .sum(s12), .diff(d12));
    task tick; #2 clk = 1; #1; clk = 0; #1; endtask
    logic [31:0] lfsr = 32'h5eed1234;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, n;
    logic [3:0] es4, ed4; logic [7:0] es8, ed8; logic [11:0] es12, ed12;

    initial begin
        for (n = 0; n < 3000; n++) begin
            step32();
            a4 = lfsr[3:0]; b4 = lfsr[7:4];
            a8 = lfsr[15:8]; b8 = lfsr[23:16];
            a12 = lfsr[11:0] ^ (n << 3); b12 = lfsr[31:20];
            if (n < 4) begin a4 = n; b4 = 4'hf; a8 = n; b8 = 8'hff; a12 = n; b12 = 12'hfff; end
            tick();
            es4 = a4 + b4; ed4 = a4 - b4; es8 = a8 + b8; ed8 = a8 - b8; es12 = a12 + b12; ed12 = a12 - b12;
            if (s4 !== es4 || d4 !== ed4 || s8 !== es8 || d8 !== ed8 || s12 !== es12 || d12 !== ed12) begin
                if (errors < 8) $display("FAIL step %0d: W=4 %0d/%0d %0d/%0d, W=8 %0d/%0d %0d/%0d, W=12 %0d/%0d %0d/%0d (sum got/expected diff got/expected)", n, s4, es4, d4, ed4, s8, es8, d8, ed8, s12, es12, d12, ed12);
                errors++;
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS acc-integ-split"); $finish;
    end
endmodule
