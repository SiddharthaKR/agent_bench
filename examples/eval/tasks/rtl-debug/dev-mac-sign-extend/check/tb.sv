module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1, clear=0, valid=0;
logic signed [7:0] a=8'sd0, b=8'sd0;
logic signed [23:0] acc;
dev_mac_sign_extend dut(.*);
task tick; @(posedge clk); #1; endtask
initial begin
    tick; rst=0;
    if (acc !== 24'sd0) $fatal(1, "FAIL reset acc=%0d", acc);

    // +3 * +4 = +12
    valid = 1; a = 8'sd3; b = 8'sd4; tick;
    if (acc !== 24'sd12) $fatal(1, "FAIL pos acc=%0d", acc);

    // + (-3 * +4) = 0
    a = -8'sd3; b = 8'sd4; tick;
    if (acc !== 24'sd0) $fatal(1, "FAIL neg prod acc=%0d expected=0", acc);

    // + (-5 * -6) = +30
    a = -8'sd5; b = -8'sd6; tick;
    if (acc !== 24'sd30) $fatal(1, "FAIL neg*neg acc=%0d expected=30", acc);

    // valid=0 holds acc
    valid = 0; a = 8'sd10; b = 8'sd10; tick;
    if (acc !== 24'sd30) $fatal(1, "FAIL hold acc=%0d expected=30", acc);

    // clear=1, valid=1 with negative product: -7 * 8 = -56
    clear = 1; valid = 1; a = -8'sd7; b = 8'sd8; tick;
    if (acc !== -24'sd56) $fatal(1, "FAIL clear+valid acc=%0d expected=-56", acc);

    // accumulate extreme negative: -128 * 127 = -16256 -> total -16312
    clear = 0; valid = 1; a = -8'sd128; b = 8'sd127; tick;
    if (acc !== -24'sd16312) $fatal(1, "FAIL extreme acc=%0d expected=-16312", acc);

    // clear=1, valid=0 clears acc to 0
    clear = 1; valid = 0; tick;
    if (acc !== 24'sd0) $fatal(1, "FAIL clear acc=%0d expected=0", acc);

    $display("PASS dev-mac-sign-extend"); $finish;
end
endmodule
