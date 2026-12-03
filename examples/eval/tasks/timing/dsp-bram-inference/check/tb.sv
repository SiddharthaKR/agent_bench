module tb;
logic clk=0; always #5 clk=~clk;
logic in_valid=0; logic [9:0] idx=0; logic [17:0] x=0;
logic out_valid; logic [35:0] y;
scaled_lookup dut(.*);

int L = 0;
logic        exp_v [1:600];
logic [35:0] exp_y [1:600];

function automatic logic [17:0] coef(input int i);
    return 18'((i * i * 37 + 11 * i + 5) & 18'h3FFFF);
endfunction

initial begin
    repeat (12) @(posedge clk);
    #1;
    in_valid = 1; idx = 10'd321; x = 18'd1000;
    for (int k = 1; k <= 12 && L == 0; k++) begin
        @(posedge clk); #1;
        in_valid = 0;
        if (out_valid === 1'b1) L = k;
    end
    if (L == 0) $fatal(1, "FAIL out_valid never asserted");
    if (y !== 36'(coef(321 ^ (1000 & 1023))) * 36'd1000) $fatal(1, "FAIL probe product %0d", y);
    $display("LATENCY %0d", L);
    repeat (12) @(posedge clk);
    #1;
    for (int i = 1; i <= 500; i++) begin
        in_valid = ($urandom_range(0, 3) != 0);
        idx = 10'($urandom);
        x   = 18'($urandom);
        exp_v[i] = in_valid;
        exp_y[i] = 36'(coef(int'(idx ^ x[9:0]))) * 36'(x);
        @(posedge clk); #1;
        if (i - L + 1 >= 1) begin
            if (out_valid !== exp_v[i - L + 1]) $fatal(1, "FAIL cycle %0d out_valid=%b expected %b", i, out_valid, exp_v[i - L + 1]);
            if (exp_v[i - L + 1] && y !== exp_y[i - L + 1]) $fatal(1, "FAIL cycle %0d y=%0d expected %0d", i, y, exp_y[i - L + 1]);
        end
    end
    $display("PASS dsp-bram-inference");
    $finish;
end
endmodule
