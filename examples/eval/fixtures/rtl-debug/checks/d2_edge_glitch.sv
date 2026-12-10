module public_repro;
    localparam int N = 3;
    localparam int L = 30;
    reg clk = 0, rst = 1, din = 0;
    wire dout;
    d2_edge_glitch #(.N(N)) dut(clk, rst, din, dout);

    reg [0:L-1] pat = 30'b011011010001111111000000000000;
    integer i, errors, cnt;
    reg outm;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        errors = 0; cnt = 0; outm = 0;
        tick();
        rst = 0;
        for (i = 0; i < L; i = i + 1) begin
            din = pat[i];
            tick();
            if (din != outm) begin
                if (cnt == N - 1) begin outm = din; cnt = 0; end
                else cnt = cnt + 1;
            end else cnt = 0;
            if (dout !== outm) begin
                $display("cycle %0d: dout expected %0d, got %0d (din=%0d, a change must be held for %0d samples)", i + 1, outm, dout, din, N);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
