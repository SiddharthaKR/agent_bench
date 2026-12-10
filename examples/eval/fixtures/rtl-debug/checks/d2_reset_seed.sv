module public_repro;
    localparam int N = 24;
    reg clk = 0, rst = 1, en = 0;
    wire [7:0] q;
    d2_reset_seed dut(clk, rst, en, q);

    reg [0:N-1] ens  = 24'b111111011111111011111111;
    reg [0:N-1] rsts = 24'b000000000100000000100000;
    integer i, errors;
    reg [7:0] qm;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        errors = 0; qm = 8'hA5;
        tick();
        rst = 0;
        for (i = 0; i < N; i = i + 1) begin
            rst = rsts[i]; en = ens[i];
            tick();
            if (rst) qm = 8'hA5;
            else if (en) qm = {qm[6:0], qm[7] ^ qm[5] ^ qm[4] ^ qm[3]};
            if (q !== qm) begin
                $display("cycle %0d: q expected %0d, got %0d (rst=%0d, en=%0d)", i + 1, qm, q, rst, en);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
