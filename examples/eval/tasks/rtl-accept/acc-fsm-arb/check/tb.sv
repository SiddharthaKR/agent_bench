// Unseen judge: random request pairs, random resets, long ties and long single-requester runs.
module tb;
    logic clk = 0, rst = 1;
    logic [1:0] req = 0;
    wire [1:0] gnt;
    acc_fsm_arb dut(.clk(clk), .rst(rst), .req(req), .gnt(gnt));
    task tick; #2 clk = 1; #1; clk = 0; #1; endtask
    logic [31:0] lfsr = 32'h5eed1234;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, n;
    logic last = 1;
    logic [1:0] expv;

    initial begin
        tick();
        rst = 0;
        for (n = 0; n < 8000; n++) begin
            step32();
            req = (n < 4000) ? lfsr[7:6] : ((lfsr[9:8] == 2'd0) ? lfsr[7:6] : 2'b11);
            step32();
            rst = (lfsr[14:9] == 6'd0);
            tick();
            if (rst) begin expv = 2'b00; last = 1; end
            else if (req == 2'b01) begin expv = 2'b01; last = 0; end
            else if (req == 2'b10) begin expv = 2'b10; last = 1; end
            else if (req == 2'b11) begin
                if (last == 0) begin expv = 2'b10; last = 1; end
                else begin expv = 2'b01; last = 0; end
            end
            else expv = 2'b00;
            if (gnt !== expv) begin
                if (errors < 8) $display("FAIL cycle %0d: gnt expected %0d, got %0d (req=%0d)", n + 1, expv, gnt, req);
                errors++;
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS acc-fsm-arb"); $finish;
    end
endmodule
