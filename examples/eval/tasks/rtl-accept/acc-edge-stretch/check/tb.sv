// Unseen judge: three window lengths, random trigger density and random resets.
module tb;
    logic clk = 0, rst = 1, trig = 0;
    logic o1, o3, o6;
    acc_edge_stretch #(.N(1)) d1(.clk(clk), .rst(rst), .trig(trig), .out(o1));
    acc_edge_stretch #(.N(3)) d3(.clk(clk), .rst(rst), .trig(trig), .out(o3));
    acc_edge_stretch #(.N(6)) d6(.clk(clk), .rst(rst), .trig(trig), .out(o6));
    task tick; #2 clk = 1; #1; clk = 0; #1; endtask
    logic [31:0] lfsr = 32'h5eed1234;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, n, r1 = 0, r3 = 0, r6 = 0;

    initial begin
        tick();
        rst = 0;
        for (n = 0; n < 8000; n++) begin
            step32();
            trig = (n < 4000) ? (lfsr[7:6] == 2'd0) : (lfsr[9:6] == 4'd0);
            step32();
            rst = (lfsr[14:9] == 6'd0);
            tick();
            if (rst) begin r1 = 0; r3 = 0; r6 = 0; end
            else begin
                r1 = trig ? 1 : (r1 > 0 ? r1 - 1 : 0);
                r3 = trig ? 3 : (r3 > 0 ? r3 - 1 : 0);
                r6 = trig ? 6 : (r6 > 0 ? r6 - 1 : 0);
            end
            if (o1 !== (r1 > 0) || o3 !== (r3 > 0) || o6 !== (r6 > 0)) begin
                if (errors < 8) $display("FAIL cycle %0d: out N=1/3/6 expected %0d%0d%0d, got %0d%0d%0d", n + 1, r1 > 0, r3 > 0, r6 > 0, o1, o3, o6);
                errors++;
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS acc-edge-stretch"); $finish;
    end
endmodule
