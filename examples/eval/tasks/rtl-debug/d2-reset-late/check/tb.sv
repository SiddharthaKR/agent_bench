// Unseen judge: random samples with resets that also hit back-to-back and with samples arriving on the cycle right after a reset.
module tb;
    logic clk = 0, rst = 1, en = 0;
    logic [7:0] din = 0, acc;
    d2_reset_late dut(.clk(clk), .rst(rst), .en(en), .din(din), .acc(acc));

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    logic [31:0] lfsr = 32'h1b873593;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, n;
    logic [7:0] am = 0;

    initial begin
        tick();
        rst = 0;
        for (n = 0; n < 8000; n++) begin
            step32();
            en = (lfsr[1:0] != 2'd0);
            din = lfsr[15:8] | 8'd1;
            rst = (lfsr[19:16] == 4'd0);
            tick();
            if (rst) am = 0;
            else if (en) am = am + din;
            if (acc !== am) begin
                if (errors < 8) $display("FAIL cycle %0d: acc expected %0d, got %0d (rst=%0d en=%0d)", n + 1, am, acc, rst, en);
                errors++;
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS d2-reset-late"); $finish;
    end
endmodule
