// Unseen judge: random event and acknowledge densities, including both together while the flag is already set.
module tb;
    logic clk = 0, rst = 1, ev = 0, ack = 0;
    logic seen;
    d2_edge_latch dut(.clk(clk), .rst(rst), .ev(ev), .ack(ack), .seen(seen));

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    logic [31:0] lfsr = 32'h0c0ffee1;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, n;
    logic m = 0;

    initial begin
        tick();
        rst = 0;
        for (n = 0; n < 6000; n++) begin
            step32();
            ev  = (n < 3000) ? (lfsr[2:0] == 3'd0) : lfsr[2];
            ack = (n < 3000) ? lfsr[5] : (lfsr[5:4] != 2'd0);
            rst = (lfsr[12:8] == 5'd0);
            tick();
            if (rst) m = 0;
            else if (ev) m = 1;
            else if (ack) m = 0;
            if (seen !== m) begin
                if (errors < 8) $display("FAIL cycle %0d: seen expected %0d, got %0d (ev=%0d ack=%0d)", n + 1, m, seen, ev, ack);
                errors++;
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS d2-edge-latch"); $finish;
    end
endmodule
