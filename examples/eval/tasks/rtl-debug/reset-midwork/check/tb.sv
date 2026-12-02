module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1,valid=0;
logic [7:0] din=0;
logic [15:0] sum;
reset_midwork dut(.*);
task tick; @(posedge clk); #1; endtask
initial begin
    tick; rst=0;
    valid=1; din=8'd3; tick;
    if(sum !== 16'd3) $fatal(1,"FAIL initial accumulation sum=%h",sum);
    rst=1; valid=1; din=8'd9; tick;
    if(sum !== 16'd0) $fatal(1,"FAIL reset during work sum=%h",sum);
    rst=0; valid=0; tick;
    if(sum !== 16'd0) $fatal(1,"FAIL hold after reset sum=%h",sum);
    valid=1; din=8'd2; tick;
    if(sum !== 16'd2) $fatal(1,"FAIL restart after reset sum=%h",sum);
    $display("PASS reset-midwork"); $finish;
end
endmodule
