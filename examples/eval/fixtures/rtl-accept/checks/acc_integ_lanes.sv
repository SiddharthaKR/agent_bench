module public_repro;
    localparam int W = 4;
    localparam int N = 2;
    localparam int L = 12;
    reg clk = 0, rst = 1;
    reg [N*W-1:0] din = 0;
    wire [N*W-1:0] dout;
    acc_integ_lanes_top dut(.clk(clk), .rst(rst), .din(din), .dout(dout));

    integer vals [0:L-1];
    integer i, k, errors;
    reg [N*W-1:0] expv;

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    initial begin
        vals[0] = 0;
        vals[1] = 18;
        vals[2] = 33;
        vals[3] = 90;
        vals[4] = 165;
        vals[5] = 240;
        vals[6] = 15;
        vals[7] = 55;
        vals[8] = 132;
        vals[9] = 255;
        vals[10] = 104;
        vals[11] = 195;
        errors = 0;
        tick();
        rst = 0;
        for (i = 0; i < L; i = i + 1) begin
            din = vals[i];
            tick();
            for (k = 0; k < N; k = k + 1) expv[k*W +: W] = din[k*W +: W] + k + 1;
            for (k = 0; k < N; k = k + 1)
                if (dout[k*W +: W] !== expv[k*W +: W]) begin
                    $display("cycle %0d: lane%0d expected %0d, got %0d (din=%0d)", i + 1, k, expv[k*W +: W], dout[k*W +: W], din);
                    errors = errors + 1;
                end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
