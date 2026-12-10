module public_repro;
    localparam int N = 16;
    reg clk = 0, rst = 1, go = 0;
    wire busy, done;
    d2_fsm_run dut(clk, rst, go, busy, done);

    // LEN is 3: go in cycle 1 gives busy in cycles 1-4 and done in cycle 5; a second go in cycle 9 does the same.
    reg [0:N-1] gos = 16'b1000000010000000;
    integer i, errors, st, c;
    reg ebusy, edone;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        errors = 0; st = 0; c = 0;
        tick();
        rst = 0;
        for (i = 0; i < N; i = i + 1) begin
            go = gos[i];
            tick();
            case (st)
                0: if (go) st = 1;
                1: begin c = 0; st = 2; end
                2: begin c = c + 1; if (c == 3) st = 3; end
                default: st = 0;
            endcase
            ebusy = (st == 1 || st == 2);
            edone = (st == 3);
            if (busy !== ebusy) begin
                $display("cycle %0d: busy expected %0d, got %0d (go=%0d)", i + 1, ebusy, busy, go);
                errors = errors + 1;
            end
            if (done !== edone) begin
                $display("cycle %0d: done expected %0d, got %0d (go=%0d)", i + 1, edone, done, go);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
