module public_repro;
    reg clk = 0, rst = 0, en = 0;
    wire [3:0] cnt;
    acc_reset_async dut(.clk(clk), .rst(rst), .en(en), .cnt(cnt));

    integer s, k, errors, cyc;
    reg [3:0] expv;

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    task check(input [3:0] e);
        begin
            cyc = cyc + 1;
            if (cnt !== e) begin
                $display("cycle %0d: cnt expected %0d, got %0d", cyc, e, cnt);
                errors = errors + 1;
            end
        end
    endtask

    initial begin
        errors = 0; cyc = 0; expv = 0;
        en = 1;
        tick();
        expv = 1;
        for (s = 0; s < 6; s = s + 1) begin
            for (k = 0; k < s + 2; k = k + 1) begin
                tick();
                expv = expv + 1;
                check(expv);
            end
            rst = 1; #1;
            check(0);
            tick();
            check(0);
            rst = 0;
            expv = 0;
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
