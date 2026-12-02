module tb;
logic signed [15:0] sample, threshold, out_sample;
logic limited;
signed_compare dut(.*);
initial begin
    // Positive sample above positive threshold -> pass
    sample=16'sd25; threshold=16'sd10; #1;
    if(out_sample !== 16'sd25 || limited !== 1'b0)
        $fatal(1,"FAIL pos above pos out=%0d lim=%b",out_sample,limited);

    // Positive sample below positive threshold -> clamp
    sample=16'sd5; threshold=16'sd10; #1;
    if(out_sample !== 16'sd10 || limited !== 1'b1)
        $fatal(1,"FAIL pos below pos out=%0d lim=%b",out_sample,limited);

    // Negative sample below positive threshold -> clamp (fails if unsigned)
    sample=-16'sd50; threshold=16'sd10; #1;
    if(out_sample !== 16'sd10 || limited !== 1'b1)
        $fatal(1,"FAIL neg below pos out=%0d lim=%b",out_sample,limited);

    // Positive sample above negative threshold -> pass (fails if unsigned)
    sample=16'sd5; threshold=-16'sd10; #1;
    if(out_sample !== 16'sd5 || limited !== 1'b0)
        $fatal(1,"FAIL pos above neg out=%0d lim=%b",out_sample,limited);

    // Negative sample below negative threshold -> clamp
    sample=-16'sd30; threshold=-16'sd10; #1;
    if(out_sample !== -16'sd10 || limited !== 1'b1)
        $fatal(1,"FAIL neg below neg out=%0d lim=%b",out_sample,limited);

    // Negative sample above negative threshold -> pass
    sample=-16'sd5; threshold=-16'sd10; #1;
    if(out_sample !== -16'sd5 || limited !== 1'b0)
        $fatal(1,"FAIL neg above neg out=%0d lim=%b",out_sample,limited);

    // Equal -> pass
    sample=-16'sd10; threshold=-16'sd10; #1;
    if(out_sample !== -16'sd10 || limited !== 1'b0)
        $fatal(1,"FAIL equal out=%0d lim=%b",out_sample,limited);

    $display("PASS signed-compare"); $finish;
end
endmodule
