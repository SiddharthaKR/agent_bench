// Unseen judge: reset pulses that never see a clock edge, resets across edges and random enables.
module tb;
    logic clk = 0, rst = 0, en = 0;
    wire [3:0] cnt;
    acc_reset_async dut(.clk(clk), .rst(rst), .en(en), .cnt(cnt));
    task tick; #2 clk = 1; #1; clk = 0; #1; endtask
    logic [31:0] lfsr = 32'h5eed1234;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, n;
    logic [3:0] expv = 0;

    initial begin
        tick();
        for (n = 0; n < 6000; n++) begin
            step32();
            en = lfsr[3];
            step32();
            case (lfsr[8:5])
                4'd0, 4'd1: begin
                    rst = 1; #1;
                    if (cnt !== 4'd0) begin if (errors < 8) $display("FAIL step %0d: cnt not zero while rst high (%0d)", n, cnt); errors++; end
                    rst = 0; #1;
                    expv = 0;
                end
                4'd2: begin
                    rst = 1; tick(); rst = 0;
                    expv = 0;
                end
                default: begin
                    tick();
                    if (en) expv = expv + 1;
                end
            endcase
            if (cnt !== expv) begin
                if (errors < 8) $display("FAIL step %0d: cnt expected %0d, got %0d", n, expv, cnt);
                errors++;
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS acc-reset-async"); $finish;
    end
endmodule
