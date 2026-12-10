module public_repro;
    localparam int N = 14;
    reg clk = 0, rst = 1;
    reg [7:0] d = 0;
    wire [7:0] q;
    d2_integ_chain_top #(.W(8), .S1(3), .S2(10)) dut(clk, rst, d, q);

    reg [7:0] dv [0:N-1];
    integer i, errors;
    reg [7:0] m1, m2;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        dv[0]=0;   dv[1]=5;   dv[2]=10;  dv[3]=20;  dv[4]=100; dv[5]=7;  dv[6]=0;
        dv[7]=50;  dv[8]=1;   dv[9]=200; dv[10]=33; dv[11]=2;  dv[12]=9; dv[13]=64;
        errors = 0; m1 = 0; m2 = 0;
        tick();
        rst = 0;
        for (i = 0; i < N; i = i + 1) begin
            d = dv[i];
            tick();
            m2 = m1 + 10;
            m1 = dv[i] + 3;
            if (q !== m2) begin
                $display("cycle %0d: q expected %0d, got %0d (d=%0d)", i + 1, m2, q, dv[i]);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
