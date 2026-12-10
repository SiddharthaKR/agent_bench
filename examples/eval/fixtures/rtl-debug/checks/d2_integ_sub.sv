module public_repro;
    localparam int N = 12;
    reg clk = 0;
    reg [7:0] a = 0, b = 0;
    wire [7:0] diff;
    wire lt;
    d2_integ_sub_top #(.W(8)) dut(clk, a, b, diff, lt);

    reg [7:0] av [0:N-1];
    reg [7:0] bv [0:N-1];
    integer i, errors;
    reg [7:0] ed;
    reg elt;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        av[0]=10;  bv[0]=3;   av[1]=3;   bv[1]=10;  av[2]=200; bv[2]=100;
        av[3]=0;   bv[3]=1;   av[4]=77;  bv[4]=77;  av[5]=255; bv[5]=1;
        av[6]=40;  bv[6]=50;  av[7]=9;   bv[7]=8;   av[8]=128; bv[8]=127;
        av[9]=5;   bv[9]=250; av[10]=60; bv[10]=20; av[11]=1;  bv[11]=2;
        errors = 0;
        for (i = 0; i < N; i = i + 1) begin
            a = av[i]; b = bv[i];
            tick();
            ed = av[i] - bv[i];
            elt = av[i] < bv[i];
            if (diff !== ed) begin
                $display("cycle %0d: diff expected %0d, got %0d (a=%0d, b=%0d)", i + 1, ed, diff, av[i], bv[i]);
                errors = errors + 1;
            end
            if (lt !== elt) begin
                $display("cycle %0d: lt expected %0d, got %0d (a=%0d, b=%0d)", i + 1, elt, lt, av[i], bv[i]);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
