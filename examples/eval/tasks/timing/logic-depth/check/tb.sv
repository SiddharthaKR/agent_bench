module tb;
logic clk=0; always #5 clk=~clk;
logic in_valid=0; logic [95:0] in_data=0; logic [6:0] thr=0;
logic out_valid, out_gt;
popcount_gt dut(.*);

int L = 0;
logic exp_v  [1:600];
logic exp_gt [1:600];

function automatic logic [95:0] rnd96();
    return {$urandom, $urandom, $urandom};
endfunction

initial begin
    repeat (12) @(posedge clk);
    #1;
    in_valid = 1; in_data = {96{1'b1}}; thr = 7'd50;
    for (int k = 1; k <= 12 && L == 0; k++) begin
        @(posedge clk); #1;
        in_valid = 0;
        if (out_valid === 1'b1) L = k;
    end
    if (L == 0) $fatal(1, "FAIL out_valid never asserted");
    if (out_gt !== 1'b1) $fatal(1, "FAIL 96 ones against threshold 50 must give out_gt=1");
    $display("LATENCY %0d", L);
    repeat (12) @(posedge clk);
    #1;
    for (int i = 1; i <= 500; i++) begin
        in_valid = ($urandom_range(0, 3) != 0);
        in_data  = rnd96();
        if (i % 7 == 0) in_data = in_data & rnd96();
        thr      = ($urandom_range(0, 1) == 0) ? 7'($countones(in_data)) + 7'($urandom_range(0, 2)) - 7'd1 : 7'($urandom_range(0, 96));
        exp_v[i]  = in_valid;
        exp_gt[i] = ($countones(in_data) > thr);
        @(posedge clk); #1;
        if (i - L + 1 >= 1) begin
            if (out_valid !== exp_v[i - L + 1]) $fatal(1, "FAIL cycle %0d out_valid=%b expected %b", i, out_valid, exp_v[i - L + 1]);
            if (exp_v[i - L + 1] && out_gt !== exp_gt[i - L + 1]) $fatal(1, "FAIL cycle %0d out_gt=%b expected %b", i, out_gt, exp_gt[i - L + 1]);
        end
    end
    $display("PASS logic-depth");
    $finish;
end
endmodule
