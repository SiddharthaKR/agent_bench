// Unseen judge: random acceptance order on both outputs, including output B accepting first, with random resets.
module tb;
    logic clk = 0, rst = 1, s_valid = 0, a_ready = 0, b_ready = 0;
    logic [7:0] s_data = 0;
    wire s_ready, a_valid, b_valid;
    wire [7:0] a_data, b_data;
    acc_vr_fork dut(.clk(clk), .rst(rst), .s_valid(s_valid), .s_ready(s_ready), .s_data(s_data),
        .a_valid(a_valid), .a_ready(a_ready), .a_data(a_data), .b_valid(b_valid), .b_ready(b_ready), .b_data(b_data));
    task tick; #2 clk = 1; #1; clk = 0; #1; endtask
    logic [31:0] lfsr = 32'h5eed1234;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, n;
    logic da = 0, db = 0, eav, ebv, esr;

    initial begin
        tick();
        rst = 0;
        for (n = 0; n < 8000; n++) begin
            step32();
            s_valid = (n < 4000) ? lfsr[6] : (lfsr[7:6] != 2'd0);
            a_ready = lfsr[9]; b_ready = (n < 4000) ? lfsr[10] : (lfsr[12:11] == 2'd0);
            s_data = lfsr[23:16];
            step32();
            rst = (lfsr[14:9] == 6'd0);
            #1;
            eav = s_valid & ~da; ebv = s_valid & ~db; esr = (a_ready | da) & (b_ready | db);
            if (a_valid !== eav || b_valid !== ebv || s_ready !== esr || a_data !== s_data || b_data !== s_data) begin
                if (errors < 8) $display("FAIL cycle %0d: a_valid/b_valid/s_ready expected %0d%0d%0d, got %0d%0d%0d", n + 1, eav, ebv, esr, a_valid, b_valid, s_ready);
                errors++;
            end
            tick();
            if (rst) begin da = 0; db = 0; end
            else if (s_valid && esr) begin da = 0; db = 0; end
            else begin
                if (eav && a_ready) da = 1;
                if (ebv && b_ready) db = 1;
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS acc-vr-fork"); $finish;
    end
endmodule
