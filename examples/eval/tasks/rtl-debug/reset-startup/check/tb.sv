module tb;
logic clk=0; always #5 clk=~clk;
logic rst_n=0,enable=0;
logic [7:0] count;
reset_startup dut(.*);
task tick; @(posedge clk); #1; endtask
initial begin
    tick; tick;
    if(count !== 8'd0) $fatal(1,"FAIL startup reset count=%h",count);
    rst_n=1; enable=1; tick;
    if(count !== 8'd1) $fatal(1,"FAIL first increment count=%h",count);
    tick;
    if(count !== 8'd2) $fatal(1,"FAIL second increment count=%h",count);
    enable=0; tick;
    if(count !== 8'd2) $fatal(1,"FAIL hold count=%h",count);
    $display("PASS reset-startup"); $finish;
end
endmodule
