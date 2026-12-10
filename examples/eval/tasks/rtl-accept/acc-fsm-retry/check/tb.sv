// Unseen judge: timeouts 1, 2 and 5, random request and acknowledge timing including acknowledges on the start edge and while idle.
module tb;
    logic clk = 0, rst = 1, req = 0, ack = 0;
    logic [2:0] busy, ok, err;
    acc_fsm_retry #(.T(1)) d1(.clk(clk), .rst(rst), .req(req), .ack(ack), .busy(busy[0]), .ok(ok[0]), .err(err[0]));
    acc_fsm_retry #(.T(2)) d2(.clk(clk), .rst(rst), .req(req), .ack(ack), .busy(busy[1]), .ok(ok[1]), .err(err[1]));
    acc_fsm_retry #(.T(5)) d5(.clk(clk), .rst(rst), .req(req), .ack(ack), .busy(busy[2]), .ok(ok[2]), .err(err[2]));
    task tick; #2 clk = 1; #1; clk = 0; #1; endtask
    logic [31:0] lfsr = 32'h5eed1234;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, n, k, Tv;
    int cnt [0:2];
    logic [2:0] eb = 0, eo, ee;

    initial begin
        cnt[0] = 0; cnt[1] = 0; cnt[2] = 0;
        tick();
        rst = 0;
        for (n = 0; n < 10000; n++) begin
            step32();
            req = (n < 5000) ? (lfsr[7:6] == 2'd0) : lfsr[6];
            ack = (n < 5000) ? lfsr[9] : (lfsr[10:9] == 2'd0);
            step32();
            rst = (lfsr[14:9] == 6'd0);
            tick();
            eo = 0; ee = 0;
            for (k = 0; k < 3; k++) begin
                Tv = (k == 0) ? 1 : (k == 1) ? 2 : 5;
                if (rst) begin eb[k] = 0; cnt[k] = 0; end
                else if (!eb[k]) begin
                    if (req) begin eb[k] = 1; cnt[k] = 1; end
                end else if (ack) begin eo[k] = 1; eb[k] = 0; end
                else if (cnt[k] == Tv) begin ee[k] = 1; eb[k] = 0; end
                else cnt[k] = cnt[k] + 1;
            end
            if (busy !== eb || ok !== eo || err !== ee) begin
                if (errors < 8) $display("FAIL cycle %0d: busy/ok/err expected %b/%b/%b, got %b/%b/%b", n + 1, eb, eo, ee, busy, ok, err);
                errors++;
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS acc-fsm-retry"); $finish;
    end
endmodule
