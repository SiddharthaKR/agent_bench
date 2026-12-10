module public_repro;
    localparam int W = 6;
    localparam int L = 15;
    reg clk = 0;
    reg signed [W-1:0] a = 0;
    reg [W-1:0] b = 0;
    wire signed [2*W-1:0] p;
    acc_arith_smul dut(.clk(clk), .a(a), .b(b), .p(p));

    integer av [0:L-1];
    integer bv [0:L-1];
    integer i, errors, expv;

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    initial begin
        av[0] = 3; bv[0] = 5;
        av[1] = -3; bv[1] = 5;
        av[2] = -1; bv[2] = 31;
        av[3] = -32; bv[3] = 31;
        av[4] = 31; bv[4] = 31;
        av[5] = 0; bv[5] = 17;
        av[6] = -7; bv[6] = 0;
        av[7] = -8; bv[7] = 9;
        av[8] = 12; bv[8] = 20;
        av[9] = -20; bv[9] = 20;
        av[10] = 5; bv[10] = 1;
        av[11] = -1; bv[11] = 1;
        av[12] = -31; bv[12] = 2;
        av[13] = 25; bv[13] = 30;
        av[14] = -25; bv[14] = 30;
        errors = 0;
        for (i = 0; i < L; i = i + 1) begin
            a = av[i]; b = bv[i];
            tick();
            expv = av[i] * bv[i];
            if (p !== expv[2*W-1:0]) begin
                $display("cycle %0d: p expected %0d, got %0d (a=%0d b=%0d)", i + 1, expv, p, av[i], bv[i]);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
