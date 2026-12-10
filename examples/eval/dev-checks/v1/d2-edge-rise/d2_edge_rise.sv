// dev-checks v1: derived only from the public task text and the port list.
module public_repro;
    reg clk = 0, rst = 1, din = 0;
    wire rise;
    d2_edge_rise dut(clk, rst, din, rise);

    integer cyc, errors, i;
    reg prev, rm;
    reg [31:0] seed;

    function [31:0] nxt(input [31:0] s);
        reg [31:0] x;
        begin x = s; x = x ^ (x << 13); x = x ^ (x >> 17); x = x ^ (x << 5); nxt = x; end
    endfunction

    task step(input r, input dd);
        begin
            rst = r; din = dd;
            #2 clk = 1; #1; clk = 0; #1;
            cyc = cyc + 1;
            if (r) begin prev = 0; rm = 0; end
            else begin rm = dd & ~prev; prev = dd; end
            if (rise !== rm) begin
                if (errors < 12) $display("cycle %0d: rise expected %0d, got %0d (rst=%0d, din=%0d)", cyc, rm, rise, r, dd);
                errors = errors + 1;
            end
        end
    endtask

    initial begin
        errors = 0; cyc = 0; prev = 0; rm = 0; seed = 32'hace0ace1;
        step(1,0);
        // Single pulses, long high levels, alternating, back-to-back pulses.
        step(0,0); step(0,1); step(0,0); step(0,1); step(0,1); step(0,1); step(0,1); step(0,0); step(0,0);
        step(0,1); step(0,0); step(0,1); step(0,0); step(0,1); step(0,0);
        // Level held high through a reset: after reset the previous sample counts as low.
        step(0,1); step(0,1); step(1,1); step(0,1); step(0,1); step(0,1);
        step(1,1); step(1,1); step(0,1); step(0,1); step(0,0); step(0,1);
        // Reset on the edge of a rise, and reset between low and high samples.
        step(0,0); step(1,1); step(0,0); step(0,1); step(1,0); step(0,1); step(0,1);
        // Random din and resets.
        for (i = 0; i < 1200; i = i + 1) begin
            seed = nxt(seed);
            step(seed[15:12] == 0, (seed[7:6] == 0) ? seed[0] : din);
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
