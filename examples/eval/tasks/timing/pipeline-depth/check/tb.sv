module tb;
logic clk=0; always #5 clk=~clk;
logic in_valid=0; logic [15:0] a0=0,a1=0,a2=0,a3=0,a4=0,a5=0,a6=0,a7=0;
logic out_valid; logic [18:0] sum;
adder_tree dut(.*);

int L = 0;
logic        exp_v   [1:600];
logic [18:0] exp_sum [1:600];

initial begin
    repeat (12) @(posedge clk);
    #1;
    in_valid = 1; a0 = 16'hFFFF; a1 = 16'hFFFF; a2 = 16'hFFFF; a3 = 16'hFFFF; a4 = 16'hFFFF; a5 = 16'hFFFF; a6 = 16'hFFFF; a7 = 16'hFFFF;
    for (int k = 1; k <= 12 && L == 0; k++) begin
        @(posedge clk); #1;
        in_valid = 0;
        if (out_valid === 1'b1) L = k;
    end
    if (L == 0) $fatal(1, "FAIL out_valid never asserted");
    if (sum !== 19'd524280) $fatal(1, "FAIL probe sum %0d", sum);
    $display("LATENCY %0d", L);
    repeat (12) @(posedge clk);
    #1;
    for (int i = 1; i <= 500; i++) begin
        in_valid = ($urandom_range(0, 3) != 0);
        a0 = 16'($urandom); a1 = 16'($urandom); a2 = 16'($urandom); a3 = 16'($urandom);
        a4 = 16'($urandom); a5 = 16'($urandom); a6 = 16'($urandom); a7 = 16'($urandom);
        exp_v[i]   = in_valid;
        exp_sum[i] = 19'(a0) + 19'(a1) + 19'(a2) + 19'(a3) + 19'(a4) + 19'(a5) + 19'(a6) + 19'(a7);
        @(posedge clk); #1;
        if (i - L + 1 >= 1) begin
            if (out_valid !== exp_v[i - L + 1]) $fatal(1, "FAIL cycle %0d out_valid=%b expected %b", i, out_valid, exp_v[i - L + 1]);
            if (exp_v[i - L + 1] && sum !== exp_sum[i - L + 1]) $fatal(1, "FAIL cycle %0d sum=%0d expected %0d", i, sum, exp_sum[i - L + 1]);
        end
    end
    $display("PASS pipeline-depth");
    $finish;
end
endmodule
