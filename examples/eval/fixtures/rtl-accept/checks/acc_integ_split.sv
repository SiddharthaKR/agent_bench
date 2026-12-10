module public_repro;
    localparam int W = 8;
    localparam int L = 8;
    reg clk = 0;
    reg [W-1:0] a = 0, b = 0;
    wire [W-1:0] sum, diff;
    acc_integ_split_top dut(.clk(clk), .a(a), .b(b), .sum(sum), .diff(diff));

    integer av [0:L-1];
    integer bv [0:L-1];
    integer i, errors;
    reg [W-1:0] es, ed;

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    initial begin
        av[0] = 10; bv[0] = 3;
        av[1] = 200; bv[1] = 100;
        av[2] = 5; bv[2] = 250;
        av[3] = 255; bv[3] = 255;
        av[4] = 0; bv[4] = 1;
        av[5] = 77; bv[5] = 78;
        av[6] = 128; bv[6] = 129;
        av[7] = 1; bv[7] = 2;
        errors = 0;
        for (i = 0; i < L; i = i + 1) begin
            a = av[i]; b = bv[i];
            tick();
            es = av[i] + bv[i]; ed = av[i] - bv[i];
            if (sum !== es) begin $display("cycle %0d: sum expected %0d, got %0d (a=%0d b=%0d)", i + 1, es, sum, av[i], bv[i]); errors = errors + 1; end
            if (diff !== ed) begin $display("cycle %0d: diff expected %0d, got %0d (a=%0d b=%0d)", i + 1, ed, diff, av[i], bv[i]); errors = errors + 1; end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
