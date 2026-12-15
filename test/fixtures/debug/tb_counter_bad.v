`timescale 1ns/1ps
// spec: count increments by 1 for each enabled clock after reset
// spec: check_count_3 expected 3
module tb_counter;
  reg clk = 0, rst = 1, en = 0;
  wire [3:0] count;
  counter dut(.clk(clk), .rst(rst), .en(en), .count(count));
  always #5 clk = ~clk;
  task check(input [8*16-1:0] name, input [3:0] exp);
    if (count !== exp) $display("FAIL %0s time=%0t expected=%0d got=%0d", name, $time, exp, count);
    else $display("PASS %0s", name);
  endtask
  initial begin
    $dumpfile("dump.vcd"); $dumpvars(0, tb_counter);
    #12 rst = 0; en = 1;
    @(posedge clk); #1 check("check_count_1", 1);
    @(posedge clk); #1 check("check_count_2", 2);
    @(posedge clk); #1 check("check_count_3", 4);
    $finish;
  end
endmodule
