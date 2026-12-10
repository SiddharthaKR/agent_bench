module public_repro;
    localparam int N = 12;
    reg clk = 0;
    reg signed [7:0] a = 0;
    wire signed [7:0] y;
    d2_arith_abs #(.W(8)) dut(clk, a, y);

    reg signed [7:0] av [0:N-1];
    integer i, errors, exp;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        av[0]=5;    av[1]=-5;   av[2]=0;    av[3]=-1;
        av[4]=-128; av[5]=-128; av[6]=-128; av[7]=127;
        av[8]=-127; av[9]=-128; av[10]=64;  av[11]=-64;
        errors = 0;
        for (i = 0; i < N; i = i + 1) begin
            a = av[i];
            tick();
            exp = av[i] < 0 ? -av[i] : av[i];
            if (exp > 127) exp = 127;
            if (y !== exp) begin
                $display("cycle %0d: y expected %0d, got %0d (a=%0d)", i + 1, exp, y, av[i]);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
