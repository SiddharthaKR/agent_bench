module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1, en=0;
logic [7:0] d=0, q;
blocking_in_ff dut(.*);
task tick; @(posedge clk); #1; endtask
initial begin
    tick; rst=0;
    if(q !== 8'd0) $fatal(1,"FAIL reset q=%h",q);

    // Shift in 4 distinct bytes with en=1; q must stay 0 for first 3 edges
    en=1; d=8'hA1; tick;
    if(q !== 8'h00) $fatal(1,"FAIL stage1 q=%h",q);

    d=8'hB2; tick;
    if(q !== 8'h00) $fatal(1,"FAIL stage2 q=%h",q);

    d=8'hC3; tick;
    if(q !== 8'h00) $fatal(1,"FAIL stage3 q=%h",q);

    d=8'hD4; tick;
    if(q !== 8'hA1) $fatal(1,"FAIL stage4 q=%h",q);

    // Pause with en=0: q must hold 8'hA1
    en=0; d=8'hFF; tick;
    if(q !== 8'hA1) $fatal(1,"FAIL hold q=%h",q);

    // Resume with en=1: next 3 bytes emerge in order
    en=1; d=8'hE5; tick;
    if(q !== 8'hB2) $fatal(1,"FAIL out2 q=%h",q);

    d=8'h00; tick;
    if(q !== 8'hC3) $fatal(1,"FAIL out3 q=%h",q);

    tick;
    if(q !== 8'hD4) $fatal(1,"FAIL out4 q=%h",q);

    tick;
    if(q !== 8'hE5) $fatal(1,"FAIL out5 q=%h",q);

    $display("PASS blocking-in-ff"); $finish;
end
endmodule
