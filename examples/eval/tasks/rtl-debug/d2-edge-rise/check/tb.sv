// Unseen judge: random single-cycle toggles, short and long runs, and random resets.
module tb;
    logic clk = 0, rst = 1, din = 0;
    logic rise;
    d2_edge_rise dut(.clk(clk), .rst(rst), .din(din), .rise(rise));

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    logic [31:0] lfsr = 32'h5eed1234;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, n;
    logic prevm = 0, exp;

    initial begin
        tick();
        rst = 0;
        for (n = 0; n < 6000; n++) begin
            step32();
            din = (n < 3000) ? lfsr[6] : (lfsr[7:6] != 2'd0);
            step32();
            rst = (lfsr[13:9] == 5'd0);
            tick();
            exp = rst ? 1'b0 : (din & ~prevm);
            prevm = rst ? 1'b0 : din;
            if (rise !== exp) begin
                if (errors < 8) $display("FAIL cycle %0d: rise expected %0d, got %0d", n + 1, exp, rise);
                errors++;
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS d2-edge-rise"); $finish;
    end
endmodule
