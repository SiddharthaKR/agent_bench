// Unseen judge: random digits biased toward the code, with idle cycles in every position, restarts, relock and resets.
module tb;
    logic clk = 0, rst = 1, en = 0, relock = 0;
    logic [1:0] digit = 0;
    logic open;
    d2_fsm_lock dut(clk, rst, en, relock, digit, open);

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    int st = 0, errors = 0, n = 0;
    logic [31:0] lfsr = 32'h0badf00d;
    logic [1:0] want;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    initial begin
        tick();
        for (int j = 0; j < 20000; j++) begin
            step32();
            case (st)
                0: want = 2'd1;
                1: want = 2'd3;
                2: want = 2'd2;
                default: want = 2'd0;
            endcase
            rst = lfsr[15:11] == 5'd0;
            en = lfsr[1:0] != 2'd0;
            relock = lfsr[18:16] == 3'd0;
            digit = (lfsr[5:4] != 2'd0) ? want : lfsr[7:6];
            tick();
            if (rst) st = 0;
            else case (st)
                0: if (en) st = (digit == 1) ? 1 : 0;
                1: if (en) st = (digit == 3) ? 2 : (digit == 1) ? 1 : 0;
                2: if (en) st = (digit == 2) ? 3 : (digit == 1) ? 1 : 0;
                default: if (relock) st = 0;
            endcase
            if (open !== (st == 3)) begin
                if (errors < 8) $display("FAIL cycle %0d: open expected %0d got %0d (en=%0d digit=%0d relock=%0d)", n, st == 3, open, en, digit, relock);
                errors++;
            end
            n++;
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS d2-fsm-lock"); $finish;
    end
endmodule
