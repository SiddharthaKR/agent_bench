// Unseen judge: random traffic with resets landing on every pipeline occupancy, including back-to-back words.
module tb;
    logic clk = 0, rst = 1, in_valid = 0;
    logic [7:0] in_data = 0;
    logic out_valid;
    logic [7:0] out_data;
    d2_reset_pipe dut(.clk(clk), .rst(rst), .in_valid(in_valid), .in_data(in_data), .out_valid(out_valid), .out_data(out_data));

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    logic [31:0] lfsr = 32'h2b7e1516;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, n;
    logic v1m = 0, v2m = 0, ovm = 0;
    logic [7:0] d1m = 0, d2m = 0, odm = 0;

    initial begin
        tick();
        rst = 0;
        for (n = 0; n < 8000; n++) begin
            step32();
            in_valid = (n < 4000) ? (lfsr[2:0] != 3'd0) : 1'b1;
            in_data = lfsr[15:8];
            rst = (lfsr[19:16] == 4'd0);
            tick();
            ovm = rst ? 1'b0 : v2m; odm = d2m; d2m = d1m; d1m = in_data;
            v2m = rst ? 1'b0 : v1m; v1m = rst ? 1'b0 : in_valid;
            if (out_valid !== ovm) begin
                if (errors < 8) $display("FAIL cycle %0d: out_valid expected %0d, got %0d", n + 1, ovm, out_valid);
                errors++;
            end else if (ovm && out_data !== odm) begin
                if (errors < 8) $display("FAIL cycle %0d: out_data expected %0d, got %0d", n + 1, odm, out_data);
                errors++;
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS d2-reset-pipe"); $finish;
    end
endmodule
