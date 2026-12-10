module public_repro;
    localparam int W = 8;
    localparam int K = 2;
    localparam int L = 33;
    reg clk = 0;
    reg signed [W-1:0] a = 0;
    wire signed [W-1:0] y;
    acc_arith_round dut(.clk(clk), .a(a), .y(y));

    integer vals [0:L-1];
    integer i, errors, expv;

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    initial begin
        vals[0] = 0;
        vals[1] = 1;
        vals[2] = 2;
        vals[3] = 3;
        vals[4] = 4;
        vals[5] = 5;
        vals[6] = 6;
        vals[7] = 7;
        vals[8] = 9;
        vals[9] = 10;
        vals[10] = 11;
        vals[11] = 30;
        vals[12] = 46;
        vals[13] = 63;
        vals[14] = 98;
        vals[15] = -1;
        vals[16] = -2;
        vals[17] = -3;
        vals[18] = -4;
        vals[19] = -5;
        vals[20] = -6;
        vals[21] = -7;
        vals[22] = -9;
        vals[23] = -10;
        vals[24] = -11;
        vals[25] = -30;
        vals[26] = -45;
        vals[27] = -63;
        vals[28] = -100;
        vals[29] = 2;
        vals[30] = -2;
        vals[31] = 6;
        vals[32] = -6;
        errors = 0;
        for (i = 0; i < L; i = i + 1) begin
            a = vals[i];
            tick();
            expv = (vals[i] + (1 << (K - 1))) >>> K;
            if (y !== expv[W-1:0]) begin
                $display("cycle %0d: y expected %0d, got %0d (a=%0d)", i + 1, expv, y, vals[i]);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
