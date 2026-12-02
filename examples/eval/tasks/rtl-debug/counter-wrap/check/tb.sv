module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1, en=0;
logic [3:0] count;
logic wrap;
counter_wrap #(.N(10)) dut(.*);
task tick; @(posedge clk); #1; endtask
integer i;
initial begin
    tick; rst=0;
    if(count !== 4'd0 || wrap !== 1'b0)
        $fatal(1,"FAIL reset count=%0d wrap=%b",count,wrap);

    // Check en=0 holds count and keeps wrap=0
    tick;
    if(count !== 4'd0 || wrap !== 1'b0)
        $fatal(1,"FAIL disabled count=%0d wrap=%b",count,wrap);

    // Count 0..8: wrap must be 0
    en=1;
    for(i=0; i<9; i=i+1) begin
        if(count !== i[3:0] || wrap !== 1'b0)
            $fatal(1,"FAIL step %0d count=%0d wrap=%b",i,count,wrap);
        tick;
    end

    // At count == 9 (N-1), wrap must be 1 while en=1
    if(count !== 4'd9 || wrap !== 1'b1)
        $fatal(1,"FAIL terminal count=%0d wrap=%b",count,wrap);

    // If en=0 at terminal count, wrap must be 0 and count must hold 9
    en=0; #1;
    if(wrap !== 1'b0) $fatal(1,"FAIL wrap high when en=0");
    tick;
    if(count !== 4'd9) $fatal(1,"FAIL count moved when en=0 count=%0d",count);

    // Re-enable at 9: wrap=1, then next tick wraps to 0
    en=1; #1;
    if(wrap !== 1'b1) $fatal(1,"FAIL wrap low on re-enable");
    tick;
    if(count !== 4'd0 || wrap !== 1'b0)
        $fatal(1,"FAIL wraparound count=%0d wrap=%b",count,wrap);

    $display("PASS counter-wrap"); $finish;
end
endmodule
