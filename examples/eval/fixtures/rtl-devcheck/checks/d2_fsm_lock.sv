// dev-checks v1: derived only from the public task text and the port list. Code is 1, 3, 2.
module public_repro;
    reg clk = 0, rst = 1, en = 0, relock = 0;
    reg [1:0] digit = 0;
    wire open;
    d2_fsm_lock dut(clk, rst, en, relock, digit, open);

    integer cyc, errors, i;
    integer st;     // 0..2 = digits matched so far, 3 = open
    reg [31:0] seed;

    function [31:0] nxt(input [31:0] s);
        reg [31:0] x;
        begin x = s; x = x ^ (x << 13); x = x ^ (x >> 17); x = x ^ (x << 5); nxt = x; end
    endfunction

    // One clock edge. relock is only driven while the lock is open (the text defines it there).
    task step(input r, input e, input [1:0] dg, input rl);
        reg [1:0] want;
        begin
            rst = r; en = e; digit = dg; relock = (st == 3) ? rl : 1'b0;
            #2 clk = 1; #1; clk = 0; #1;
            cyc = cyc + 1;
            if (r) st = 0;
            else if (st == 3) begin if (rl) st = 0; end
            else if (e) begin
                want = (st == 0) ? 2'd1 : (st == 1) ? 2'd3 : 2'd2;
                if (dg == want) st = st + 1;
                else if (dg == 2'd1) st = 1;
                else st = 0;
            end
            if (open !== (st == 3)) begin
                if (errors < 12) $display("cycle %0d: open expected %0d, got %0d (en=%0d, digit=%0d, relock=%0d, matched=%0d)", cyc, st == 3, open, e, dg, relock, st);
                errors = errors + 1;
            end
        end
    endtask

    task enter(input [1:0] dg); step(0,1,dg,0); endtask
    task idle(input [1:0] dg);  step(0,0,dg,0); endtask

    initial begin
        errors = 0; cyc = 0; st = 0; seed = 32'h5eed1234;
        step(1,0,0,0);
        // Plain entry, and the lock staying open with further digits.
        enter(1); enter(3); enter(2); enter(0); enter(1); idle(2);
        step(0,0,0,1);                       // relock with en low
        // Progress held across en-low cycles at every position, whatever digit shows.
        enter(1); idle(0); idle(2); idle(3); enter(3); idle(1); idle(0); idle(3); enter(2); idle(1);
        step(0,1,0,1);                       // relock with en high
        // A 1 restarts a fresh attempt at every position.
        enter(1); enter(1); enter(3); enter(2);               // 1,1,3,2
        step(0,0,0,1);
        enter(1); enter(3); enter(1); enter(3); enter(2);     // 1,3,1,3,2
        step(0,0,0,1);
        enter(1); enter(1); enter(1); enter(3); enter(2);     // 1,1,1,3,2
        step(0,0,0,1);
        // Wrong digits abandon: 0, 2 and 3 at each position, and a 3 or 2 in the start state.
        enter(3); enter(2); enter(1); enter(3); enter(3); enter(2);   // fails at position 3, then no open
        enter(1); enter(0); enter(3); enter(2);
        enter(1); enter(3); enter(0); enter(2);
        enter(1); enter(3); enter(3); enter(2);
        enter(1); enter(2); enter(3); enter(2);
        // Digit 1 held with en low must not restart or advance.
        enter(1); enter(3); idle(1); enter(2);
        // Reset mid-attempt and while open.
        enter(1); enter(3); step(1,1,2,0); enter(2);
        enter(1); enter(3); enter(2); step(1,0,0,0); idle(0); enter(1); enter(3); enter(2);
        step(0,0,0,1);
        // Random with a bias towards the next correct digit.
        for (i = 0; i < 1200; i = i + 1) begin
            seed = nxt(seed);
            if (seed[7:5] < 5 && st != 3) step(seed[14:11] == 0, seed[9:8] != 0, (st == 0) ? 2'd1 : (st == 1) ? 2'd3 : 2'd2, 0);
            else step(seed[14:11] == 0, seed[9:8] != 0, seed[17:16], seed[20:19] == 0);
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
