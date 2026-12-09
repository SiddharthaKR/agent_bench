module public_repro;
    localparam int N = 12;
    reg clk = 0;
    reg signed [7:0] a = 0, b = 0;
    wire signed [7:0] y;
    d2_sat_add #(.W(8)) dut(clk, a, b, y);

    reg signed [7:0] av [0:N-1];
    reg signed [7:0] bv [0:N-1];
    integer i, errors, sum, exp;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        av[0]=0;    bv[0]=0;
        av[1]=50;   bv[1]=-20;
        av[2]=100;  bv[2]=100;
        av[3]=-100; bv[3]=-100;
        av[4]=127;  bv[4]=1;
        av[5]=-128; bv[5]=-1;
        av[6]=-1;   bv[6]=-1;
        av[7]=-128; bv[7]=-128;
        av[8]=-90;  bv[8]=-50;
        av[9]=60;   bv[9]=67;
        av[10]=-64; bv[10]=-64;
        av[11]=-70; bv[11]=69;
        errors = 0;
        for (i = 0; i < N; i = i + 1) begin
            a = av[i]; b = bv[i];
            tick();
            sum = av[i] + bv[i];
            exp = sum > 127 ? 127 : sum < -128 ? -128 : sum;
            if (y !== exp) begin
                $display("cycle %0d: y expected %0d, got %0d (a=%0d, b=%0d)", i + 1, exp, y, av[i], bv[i]);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
