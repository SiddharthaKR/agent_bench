// Unseen judge: release lengths 1, 3 and 5 with sparse and dense reset pulses.
module tb;
    logic clk = 0, rst_in = 1;
    logic o1, o3, o5;
    acc_reset_release #(.HOLD(1)) d1(.clk(clk), .rst_in(rst_in), .rst_out(o1));
    acc_reset_release #(.HOLD(3)) d3(.clk(clk), .rst_in(rst_in), .rst_out(o3));
    acc_reset_release #(.HOLD(5)) d5(.clk(clk), .rst_in(rst_in), .rst_out(o5));
    task tick; #2 clk = 1; #1; clk = 0; #1; endtask
    logic [31:0] lfsr = 32'h5eed1234;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, n, k;

    initial begin
        tick();
        k = 0;
        for (n = 0; n < 8000; n++) begin
            step32();
            rst_in = (n < 4000) ? (lfsr[8:6] == 3'd0) : (lfsr[7:6] == 2'd0);
            tick();
            if (rst_in) k = 0; else k++;
            if (o1 !== (k < 1) || o3 !== (k < 3) || o5 !== (k < 5)) begin
                if (errors < 8) $display("FAIL cycle %0d: rst_out HOLD=1/3/5 expected %0d%0d%0d, got %0d%0d%0d", n + 1, k < 1, k < 3, k < 5, o1, o3, o5);
                errors++;
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS acc-reset-release"); $finish;
    end
endmodule
