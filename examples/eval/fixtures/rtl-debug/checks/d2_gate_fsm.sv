module public_repro;
    localparam int N = 18;
    reg clk = 0, rst = 1, arm = 0, start = 0, stop = 0;
    wire busy, done;
    d2_gate_fsm dut(clk, rst, arm, start, stop, busy, done);

    // Events per cycle: arm, start, stop. Cycles 1 and 11 start without being armed.
    reg [0:N-1] arms   = 18'b000000100000000000;
    reg [0:N-1] starts = 18'b010000010001100000;
    reg [0:N-1] stops  = 18'b000010000100100000;
    integer i, errors, st;
    reg ebusy, edone;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        errors = 0; st = 0;
        tick();
        rst = 0;
        for (i = 0; i < N; i = i + 1) begin
            arm = arms[i]; start = starts[i]; stop = stops[i];
            tick();
            case (st)
                0: if (arm) st = 1;
                1: if (start) st = 2;
                2: if (stop) st = 3;
                default: st = 0;
            endcase
            ebusy = (st == 2);
            edone = (st == 3);
            if (busy !== ebusy) begin
                $display("cycle %0d: busy expected %0d, got %0d (arm=%0d, start=%0d, stop=%0d)", i + 1, ebusy, busy, arm, start, stop);
                errors = errors + 1;
            end
            if (done !== edone) begin
                $display("cycle %0d: done expected %0d, got %0d (arm=%0d, start=%0d, stop=%0d)", i + 1, edone, done, arm, start, stop);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
