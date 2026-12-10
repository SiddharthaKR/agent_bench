// dev-checks v1: derived only from the public task text and the port list.
module public_repro;
    reg clk = 0, rst = 1, load = 0, en = 0;
    reg [3:0] d = 0;
    wire [3:0] q;
    wire full;
    d2_reset_load dut(clk, rst, load, en, d, q, full);

    integer cyc, errors;
    reg [3:0] qm;
    reg fm;
    reg [31:0] seed;

    function [31:0] nxt(input [31:0] s);
        reg [31:0] x;
        begin x = s; x = x ^ (x << 13); x = x ^ (x >> 17); x = x ^ (x << 5); nxt = x; end
    endfunction

    // Apply one clock edge with the given inputs, update the model, compare.
    task step(input r, input l, input e, input [3:0] dd);
        begin
            rst = r; load = l; en = e; d = dd;
            #2 clk = 1; #1; clk = 0; #1;
            cyc = cyc + 1;
            if (r) begin qm = 0; fm = 0; end
            else if (l) qm = dd;               // load: q takes d, full is held
            else begin
                if (qm == 4'd15) fm = 1;       // observed 15 with no rst/load, regardless of en
                if (e) qm = qm + 1;
            end
            if (q !== qm) begin
                if (errors < 12) $display("cycle %0d: q expected %0d, got %0d (rst=%0d, load=%0d, en=%0d, d=%0d)", cyc, qm, q, r, l, e, dd);
                errors = errors + 1;
            end
            if (full !== fm) begin
                if (errors < 12) $display("cycle %0d: full expected %0d, got %0d (rst=%0d, load=%0d, en=%0d, d=%0d)", cyc, fm, full, r, l, e, dd);
                errors = errors + 1;
            end
        end
    endtask

    integer i;
    initial begin
        errors = 0; cyc = 0; qm = 0; fm = 0; seed = 32'h1badf00d;
        step(1,0,0,0);
        // Reset beats load and en.
        step(0,1,0,4'd9); step(1,1,1,4'd7); step(1,1,0,4'd5); step(0,0,1,0);
        // Count up to 15 with en, then wrap; full is set the edge after 15 is seen.
        step(0,1,0,4'd13); for (i = 0; i < 6; i = i + 1) step(0,0,1,0);
        // Sticky: full survives en=0 holds, loads of other values and wrap.
        step(0,0,0,0); step(0,0,0,0); step(0,1,1,4'd2); step(0,1,0,4'd0); step(0,0,1,0); step(0,0,0,0);
        // reset clears full even with load high.
        step(1,1,0,4'd15); step(0,0,0,0);
        // 15 reached while en=0: full still becomes high at the next non-load edge.
        step(0,1,0,4'd15); step(0,0,0,0); step(0,0,0,0); step(0,1,0,4'd3); step(0,0,1,0);
        step(1,0,0,0);
        // load 15 with en=1: the load edge itself does not set full.
        step(0,1,1,4'd15); step(0,1,1,4'd15); step(0,1,0,4'd14); step(0,0,1,0); step(0,0,0,0); step(0,0,1,0);
        // reset then load while full is high, then reset on the same edge as the 15 observation.
        step(1,0,1,4'd1); step(0,1,1,4'd15); step(1,0,1,0); step(0,0,1,0);
        step(0,1,0,4'd15); step(1,1,1,4'd15); step(0,0,0,0);
        // Pseudo-random mix, including loads of 14/15 to exercise full often.
        for (i = 0; i < 600; i = i + 1) begin
            seed = nxt(seed);
            step(seed[3:0] == 0, seed[6:4] < 3, seed[8:7] != 0, (seed[9] ? 4'd14 + seed[10] : seed[15:12]));
            if (i % 40 == 39) begin
                step(1,0,0,0);
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
