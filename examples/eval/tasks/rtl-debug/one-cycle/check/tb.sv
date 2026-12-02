module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1, in_valid=0; logic [7:0] in_data=0; logic out_valid; logic [7:0] out_data;
one_cycle dut(.*);
task tick; @(posedge clk); #1; endtask
initial begin
    tick; rst=0;
    in_valid=1; in_data=8'd10; tick;
    in_valid=0; in_data=8'd0; tick;
    if (!out_valid || out_data !== 8'd11) $fatal(1,"FAIL first result valid=%b data=%0d",out_valid,out_data);
    tick;
    if (out_valid) $fatal(1,"FAIL bubble was not preserved");
    in_valid=1; in_data=8'd41; tick;
    in_valid=1; in_data=8'd7; tick;
    if (!out_valid || out_data !== 8'd42) $fatal(1,"FAIL back-to-back first");
    tick;
    if (!out_valid || out_data !== 8'd8) $fatal(1,"FAIL back-to-back second");
    $display("PASS one-cycle"); $finish;
end
endmodule
