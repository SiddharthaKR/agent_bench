// Unseen judge: random load, enable and reset, with loads of 13 to 15 so the sticky flag is high when reset and load coincide.
module tb;
    logic clk = 0, rst = 1, load = 0, en = 0;
    logic [3:0] d = 0, q;
    logic full;
    d2_reset_load dut(.clk(clk), .rst(rst), .load(load), .en(en), .d(d), .q(q), .full(full));

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    logic [31:0] lfsr = 32'h9e3779b9;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, n;
    logic [3:0] qm = 0;
    logic fm = 0;

    initial begin
        tick();
        rst = 0;
        for (n = 0; n < 8000; n++) begin
            step32();
            load = (lfsr[2:0] == 3'd0);
            en = lfsr[3] | lfsr[4];
            rst = (lfsr[8:5] == 4'd0);
            d = lfsr[11] ? {2'b11, lfsr[13:12]} : lfsr[15:12];
            tick();
            if (rst) begin qm = 0; fm = 0; end
            else if (load) qm = d;
            else begin
                if (qm == 4'd15) fm = 1;
                if (en) qm = qm + 1;
            end
            if (q !== qm) begin
                if (errors < 8) $display("FAIL cycle %0d: q expected %0d, got %0d (rst=%0d load=%0d)", n + 1, qm, q, rst, load);
                errors++;
            end
            if (full !== fm) begin
                if (errors < 8) $display("FAIL cycle %0d: full expected %0d, got %0d", n + 1, fm, full);
                errors++;
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS d2-reset-load"); $finish;
    end
endmodule
