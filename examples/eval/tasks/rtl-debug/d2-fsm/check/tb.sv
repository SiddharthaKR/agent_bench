// Unseen judge: random event streams, simultaneous events, events in every state, resets in every state.
module tb;
    logic clk = 0, rst = 1, arm = 0, start = 0, stop = 0;
    logic busy, done;
    d2_gate_fsm dut(clk, rst, arm, start, stop, busy, done);

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    int st = 0, errors = 0, n = 0;
    logic [31:0] lfsr = 32'h5eed1234;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    task cycle(input logic r, input logic a, input logic s, input logic p);
        rst = r; arm = a; start = s; stop = p;
        tick();
        if (r) st = 0;
        else case (st)
            0: if (a) st = 1;
            1: if (s) st = 2;
            2: if (p) st = 3;
            default: st = 0;
        endcase
        if (busy !== (st == 2) || done !== (st == 3)) begin
            if (errors < 8) $display("FAIL cycle %0d: busy expected %0d got %0d, done expected %0d got %0d (arm=%0d start=%0d stop=%0d)", n, st == 2, busy, st == 3, done, a, s, p);
            errors++;
        end
        n++;
    endtask

    initial begin
        tick(); st = 0;
        // Every event combination in every reachable state.
        for (int pre = 0; pre < 4; pre++) for (int ev = 0; ev < 8; ev++) begin
            cycle(1, 0, 0, 0);
            if (pre >= 1) cycle(0, 1, 0, 0);
            if (pre >= 2) cycle(0, 0, 1, 0);
            if (pre >= 3) cycle(0, 0, 0, 1);
            cycle(0, ev[0], ev[1], ev[2]);
            cycle(0, 0, 0, 0);
            cycle(0, 0, 0, 0);
        end
        // Random stream with sparse resets.
        for (int j = 0; j < 6000; j++) begin
            step32();
            cycle(lfsr[12:8] == 5'd0, lfsr[1:0] == 2'd0, lfsr[3:2] != 2'd0, lfsr[6:4] == 3'd0);
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS d2-fsm"); $finish;
    end
endmodule
