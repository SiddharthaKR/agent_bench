module public_repro;
    localparam int N = 12;
    reg clk = 0;
    reg signed [7:0] a = 0, b = 0;
    wire signed [7:0] y;
    d2_arith_smax #(.W(8)) dut(clk, a, b, y);

    reg signed [7:0] av [0:N-1];
    reg signed [7:0] bv [0:N-1];
    integer i, errors, exp;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        av[0]=3;    bv[0]=9;
        av[1]=-5;   bv[1]=3;
        av[2]=-100; bv[2]=7;
        av[3]=-1;   bv[3]=0;
        av[4]=-128; bv[4]=127;
        av[5]=-20;  bv[5]=-30;
        av[6]=-50;  bv[6]=-60;
        av[7]=-7;   bv[7]=-7;
        av[8]=-64;  bv[8]=1;
        av[9]=120;  bv[9]=100;
        av[10]=-2;  bv[10]=-1;
        av[11]=-90; bv[11]=60;
        errors = 0;
        for (i = 0; i < N; i = i + 1) begin
            a = av[i]; b = bv[i];
            tick();
            exp = av[i] > bv[i] ? av[i] : bv[i];
            if (y !== exp) begin
                $display("cycle %0d: y expected %0d, got %0d (a=%0d, b=%0d)", i + 1, exp, y, av[i], bv[i]);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
