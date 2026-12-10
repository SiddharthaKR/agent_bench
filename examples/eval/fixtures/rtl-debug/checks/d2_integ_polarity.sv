module public_repro;
    localparam int N = 14;
    reg clk = 0, rst_n = 0, en = 0;
    reg [7:0] din = 0;
    wire [7:0] total;
    d2_integ_polarity_top #(.W(8)) dut(clk, rst_n, en, din, total);

    reg [7:0] dv [0:N-1];
    reg [0:N-1] ens = 14'b01101111011011;
    integer i, errors;
    reg [7:0] etotal;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        dv[0]=5;  dv[1]=7;   dv[2]=1;  dv[3]=9;  dv[4]=20; dv[5]=3;  dv[6]=100;
        dv[7]=60; dv[8]=2;   dv[9]=4;  dv[10]=8; dv[11]=1; dv[12]=30; dv[13]=2;
        errors = 0; etotal = 0;
        tick(); tick();
        rst_n = 1;
        for (i = 0; i < N; i = i + 1) begin
            din = dv[i]; en = ens[i];
            tick();
            if (en) etotal = etotal + dv[i];
            if (total !== etotal) begin
                $display("cycle %0d: total expected %0d, got %0d (en=%0d, din=%0d)", i + 1, etotal, total, en, din);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
