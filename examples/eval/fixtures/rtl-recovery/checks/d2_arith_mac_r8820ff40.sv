module public_repro;
    localparam int N = 12;
    reg clk = 0, clr = 1;
    reg [7:0] a = 0, b = 0;
    wire [19:0] acc;
    d2_arith_mac #(.W(8)) dut(clk, clr, a, b, acc);

    reg [7:0] av [0:N-1];
    reg [7:0] bv [0:N-1];
    integer i, errors, total;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        av[0]=2;    bv[0]=3;
        av[1]=10;   bv[1]=10;
        av[2]=20;   bv[2]=20;
        av[3]=100;  bv[3]=100;
        av[4]=255;  bv[4]=128;
        av[5]=0;    bv[5]=77;
        av[6]=15;   bv[6]=17;
        av[7]=200;  bv[7]=100;
        av[8]=1;    bv[8]=1;
        av[9]=90;   bv[9]=250;
        av[10]=7;   bv[10]=9;
        av[11]=128; bv[11]=128;
        errors = 0; total = 0;
        tick();
        clr = 0;
        for (i = 0; i < N; i = i + 1) begin
            a = av[i]; b = bv[i];
            tick();
            total = total + av[i] * bv[i];
            if (acc !== total) begin
                $display("cycle %0d: acc expected %0d, got %0d (a=%0d, b=%0d)", i + 1, total, acc, av[i], bv[i]);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
