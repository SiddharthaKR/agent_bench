module public_repro;
    localparam int N = 28;
    reg clk = 0, rst = 1, din = 0;
    wire rise;
    d2_edge_rise dut(clk, rst, din, rise);

    reg [0:N-1] pat = 28'b0011100001110000011110000110;
    integer i, errors;
    reg prevm, exp;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        errors = 0; prevm = 0;
        tick();
        rst = 0;
        for (i = 0; i < N; i = i + 1) begin
            din = pat[i];
            tick();
            exp = din & ~prevm;
            prevm = din;
            if (rise !== exp) begin
                $display("cycle %0d: rise expected %0d, got %0d (din=%0d)", i + 1, exp, rise, din);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
