module public_repro;
    localparam int T = 3;
    localparam int N = 24;
    reg clk = 0, rst = 1, din = 0;
    wire level;
    d2_edge_timing #(.THRESH(T)) dut(clk, rst, din, level);

    reg [0:N-1] pat = 24'b011111011101011110011110;
    integer i, run, errors;
    reg exp;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        errors = 0; run = 0; exp = 0;
        tick();
        rst = 0;
        for (i = 0; i < N; i = i + 1) begin
            din = pat[i];
            tick();
            if (din) begin
                if (run < 15) run = run + 1;
                exp = (run >= T);
            end else begin
                run = 0;
                exp = 0;
            end
            if (level !== exp) begin
                $display("cycle %0d: level expected %0d, got %0d (din=%0d, consecutive high samples=%0d, threshold=%0d)", i + 1, exp, level, din, run, T);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
