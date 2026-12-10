// Unseen judge: four (R, G, Y) settings including all-ones and long phases, several periods, resets in every phase.
module d2_traffic_chk #(
    parameter int R = 3,
    parameter int G = 4,
    parameter int Y = 2
) (
    output int errors
);
    logic clk = 0, rst = 1;
    logic [1:0] light;
    d2_fsm_traffic #(.R(R), .G(G), .Y(Y)) dut(.clk(clk), .rst(rst), .light(light));

    logic [31:0] lfsr = 32'h2468ace + R * 7 + G * 31 + Y * 101;
    int k, t, e;
    initial begin
        errors = 0; k = 0;
        #2 clk = 1; #1; clk = 0; #1;
        rst = 0;
        for (int n = 0; n < 3000; n++) begin
            lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]};
            rst = lfsr[11:7] == 5'd0 && n > 60;
            #2 clk = 1; #1; clk = 0; #1;
            k = rst ? 0 : k + 1;
            t = k % (R + G + Y);
            e = t < R ? 0 : t < R + G ? 1 : 2;
            if (light !== e[1:0]) begin
                if (errors < 4) $display("FAIL R=%0d G=%0d Y=%0d cycle %0d: light expected %0d got %0d", R, G, Y, n, e, light);
                errors++;
            end
        end
    end
endmodule

module tb;
    int e0, e1, e2, e3;
    d2_traffic_chk #(.R(3), .G(4), .Y(2)) c0(.errors(e0));
    d2_traffic_chk #(.R(1), .G(1), .Y(1)) c1(.errors(e1));
    d2_traffic_chk #(.R(6), .G(2), .Y(9)) c2(.errors(e2));
    d2_traffic_chk #(.R(20), .G(33), .Y(1)) c3(.errors(e3));
    initial begin
        #100000;
        if (e0 + e1 + e2 + e3) $fatal(1, "FAIL %0d mismatches (%0d %0d %0d %0d)", e0 + e1 + e2 + e3, e0, e1, e2, e3);
        $display("PASS d2-fsm-traffic"); $finish;
    end
endmodule
