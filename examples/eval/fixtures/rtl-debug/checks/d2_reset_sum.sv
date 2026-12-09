module public_repro;
    localparam int N = 18;
    reg clk = 0, rst = 1, en = 0;
    reg [7:0] din = 0;
    wire [9:0] result;
    wire done;
    d2_reset_sum dut(clk, rst, en, din, result, done);

    // Per cycle: reset, enable, data. Group A completes; group B is cut off by a reset; group C is complete.
    reg [0:N-1] rsts = 18'b000000000100000000;
    reg [0:N-1] ens  = 18'b011110110011110000;
    reg [7:0] data [0:N-1];
    integer i, errors, msum, mcnt;
    reg [9:0] mres;
    reg mdone;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        data[0]=0; data[1]=10; data[2]=20; data[3]=30; data[4]=40; data[5]=0; data[6]=5; data[7]=6;
        data[8]=0; data[9]=0; data[10]=1; data[11]=2; data[12]=3; data[13]=4;
        data[14]=0; data[15]=0; data[16]=0; data[17]=0;
        errors = 0; msum = 0; mcnt = 0; mres = 0; mdone = 0;
        tick();
        rst = 0;
        for (i = 0; i < N; i = i + 1) begin
            rst = rsts[i]; en = ens[i]; din = data[i];
            tick();
            mdone = 0;
            if (rst) begin
                msum = 0; mcnt = 0; mres = 0;
            end else if (en) begin
                if (mcnt == 3) begin
                    mres = msum + din; msum = 0; mcnt = 0; mdone = 1;
                end else begin
                    msum = msum + din; mcnt = mcnt + 1;
                end
            end
            if (result !== mres) begin
                $display("cycle %0d: result expected %0d, got %0d (rst=%0d, en=%0d, din=%0d)", i + 1, mres, result, rst, en, din);
                errors = errors + 1;
            end
            if (done !== mdone) begin
                $display("cycle %0d: done expected %0d, got %0d (rst=%0d, en=%0d, din=%0d)", i + 1, mdone, done, rst, en, din);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
