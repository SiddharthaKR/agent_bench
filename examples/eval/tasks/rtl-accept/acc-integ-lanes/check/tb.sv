// Unseen judge: one, three and four lanes of different widths with random data and random resets.
module tb;
    logic clk = 0, rst = 1;
    logic [3:0] din1 = 0;   wire [3:0] dout1;
    logic [11:0] din3 = 0;  wire [11:0] dout3;
    logic [19:0] din4 = 0;  wire [19:0] dout4;
    acc_integ_lanes_top #(.W(4), .N(1)) u1(.clk(clk), .rst(rst), .din(din1), .dout(dout1));
    acc_integ_lanes_top #(.W(4), .N(3)) u3(.clk(clk), .rst(rst), .din(din3), .dout(dout3));
    acc_integ_lanes_top #(.W(5), .N(4)) u4(.clk(clk), .rst(rst), .din(din4), .dout(dout4));
    task tick; #2 clk = 1; #1; clk = 0; #1; endtask
    logic [31:0] lfsr = 32'h5eed1234;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, n, k;
    logic [3:0] e1; logic [11:0] e3; logic [19:0] e4;

    initial begin
        tick();
        rst = 0;
        for (n = 0; n < 4000; n++) begin
            step32();
            din1 = lfsr[3:0]; din3 = lfsr[15:4]; din4 = lfsr[31:12];
            step32();
            rst = (lfsr[14:9] == 6'd0);
            tick();
            e1 = 0; e3 = 0; e4 = 0;
            if (!rst) begin
                for (k = 0; k < 1; k++) e1[k*4 +: 4] = din1[k*4 +: 4] + k + 1;
                for (k = 0; k < 3; k++) e3[k*4 +: 4] = din3[k*4 +: 4] + k + 1;
                for (k = 0; k < 4; k++) e4[k*5 +: 5] = din4[k*5 +: 5] + k + 1;
            end
            if (dout1 !== e1 || dout3 !== e3 || dout4 !== e4) begin
                if (errors < 8) $display("FAIL cycle %0d: N=1 %0d/%0d, N=3 %0d/%0d, N=4 %0d/%0d (got/expected)", n + 1, dout1, e1, dout3, e3, dout4, e4);
                errors++;
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS acc-integ-lanes"); $finish;
    end
endmodule
