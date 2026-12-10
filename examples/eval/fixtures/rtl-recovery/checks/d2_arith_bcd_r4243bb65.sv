module public_repro;
    localparam int N = 12;
    reg clk = 0, cin = 0;
    reg [3:0] a = 0, b = 0;
    wire [3:0] sum;
    wire cout;
    d2_arith_bcd dut(clk, a, b, cin, sum, cout);

    reg [3:0] av [0:N-1];
    reg [3:0] bv [0:N-1];
    reg [N-1:0] cv;
    integer i, errors, t, esum, ecout;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        av[0]=2; bv[0]=3;  av[1]=5; bv[1]=5;  av[2]=9; bv[2]=3;  av[3]=7; bv[3]=8;
        av[4]=6; bv[4]=6;  av[5]=4; bv[5]=5;  av[6]=9; bv[6]=9;  av[7]=0; bv[7]=0;
        av[8]=8; bv[8]=4;  av[9]=1; bv[9]=2;  av[10]=3; bv[10]=9; av[11]=9; bv[11]=8;
        cv = 12'b000000000100;
        errors = 0;
        for (i = 0; i < N; i = i + 1) begin
            a = av[i]; b = bv[i]; cin = cv[i];
            tick();
            t = av[i] + bv[i] + cv[i];
            esum = t > 9 ? t - 10 : t;
            ecout = t > 9;
            if (sum !== esum) begin
                $display("cycle %0d: sum expected %0d, got %0d (a=%0d, b=%0d, cin=%0d)", i + 1, esum, sum, av[i], bv[i], cv[i]);
                errors = errors + 1;
            end
            if (cout !== ecout) begin
                $display("cycle %0d: cout expected %0d, got %0d (a=%0d, b=%0d, cin=%0d)", i + 1, ecout, cout, av[i], bv[i], cv[i]);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
