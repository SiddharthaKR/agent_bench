// Unseen judge: LEN of 1, 3 and 6; random start pulses (including held-high go and pulses mid-job) and resets.
module d2_run_chk #(
    parameter int LEN = 3
) (
    output int errors
);
    logic clk = 0, rst = 1, go = 0;
    logic busy, done;
    d2_fsm_run #(.LEN(LEN)) dut(.clk(clk), .rst(rst), .go(go), .busy(busy), .done(done));

    logic [31:0] lfsr = 32'h5a5a5a5 + LEN;
    int st = 0, c = 0;
    initial begin
        errors = 0;
        #2 clk = 1; #1; clk = 0; #1;
        for (int n = 0; n < 6000; n++) begin
            lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]};
            rst = lfsr[14:10] == 5'd0;
            go = (n % 400 > 300) ? 1'b1 : (lfsr[2:0] == 3'd0);
            #2 clk = 1; #1; clk = 0; #1;
            if (rst) begin st = 0; c = 0; end
            else case (st)
                0: if (go) st = 1;
                1: begin c = 0; st = 2; end
                2: begin c = c + 1; if (c == LEN) st = 3; end
                default: st = 0;
            endcase
            if (busy !== (st == 1 || st == 2) || done !== (st == 3)) begin
                if (errors < 4) $display("FAIL LEN=%0d cycle %0d: busy expected %0d got %0d, done expected %0d got %0d (go=%0d)", LEN, n, st == 1 || st == 2, busy, st == 3, done, go);
                errors++;
            end
        end
    end
endmodule

module tb;
    int e0, e1, e2;
    d2_run_chk #(.LEN(3)) c0(.errors(e0));
    d2_run_chk #(.LEN(1)) c1(.errors(e1));
    d2_run_chk #(.LEN(6)) c2(.errors(e2));
    initial begin
        #100000;
        if (e0 + e1 + e2) $fatal(1, "FAIL %0d mismatches (%0d %0d %0d)", e0 + e1 + e2, e0, e1, e2);
        $display("PASS d2-fsm-run"); $finish;
    end
endmodule
