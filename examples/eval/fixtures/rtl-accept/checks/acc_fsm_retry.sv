module public_repro;
    localparam int T = 4;
    localparam int L = 56;
    reg clk = 0, rst = 1, req = 0, ack = 0;
    wire busy, ok, err;
    acc_fsm_retry dut(.clk(clk), .rst(rst), .req(req), .ack(ack), .busy(busy), .ok(ok), .err(err));

    reg [0:L-1] rqp = 56'b10000001000000100000010000001000000100000010000001000000;
    reg [0:L-1] akp = 56'b00000000010000000010001000000000100000000000001000001000;
    integer i, errors, n;
    reg eb, eo, ee;

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    initial begin
        errors = 0; eb = 0; eo = 0; ee = 0; n = 0;
        tick();
        rst = 0;
        for (i = 0; i < L; i = i + 1) begin
            req = rqp[i]; ack = akp[i];
            tick();
            eo = 0; ee = 0;
            if (!eb) begin
                if (req) begin eb = 1; n = 1; end
            end else if (ack) begin eo = 1; eb = 0; end
            else if (n == T) begin ee = 1; eb = 0; end
            else n = n + 1;
            if (busy !== eb) begin $display("cycle %0d: busy expected %0d, got %0d", i + 1, eb, busy); errors = errors + 1; end
            if (ok !== eo) begin $display("cycle %0d: ok expected %0d, got %0d", i + 1, eo, ok); errors = errors + 1; end
            if (err !== ee) begin $display("cycle %0d: err expected %0d, got %0d", i + 1, ee, err); errors = errors + 1; end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
