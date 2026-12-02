module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1, valid=0; logic [7:0] din=0; logic [15:0] sum;
always_zero dut(.*);
task tick; @(posedge clk); #1; endtask
initial begin
    tick; rst=0; din=8'd3; valid=1; tick;
    din=8'd4; tick;
    valid=0; din=8'd99; tick;
    if (sum !== 16'd7) $fatal(1,"FAIL expected accumulated sum 7, got %0d",sum);
    $display("PASS always-zero"); $finish;
end
endmodule
