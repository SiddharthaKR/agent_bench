`timescale 1ns/1ns
module counter_tb;
  logic clk = 0, rst = 0, load = 0, en = 0;
  logic [3:0] d = 0;
  logic [3:0] q;
  logic [3:0] exp;
  bit known = 0;  // q is unknown until the first reset or load

  counter dut (.clk(clk), .rst(rst), .load(load), .en(en), .d(d), .q(q));

  always #5 clk = ~clk;

  task check(input string what);
    if (known && q !== exp) begin
      $display("FAIL: %s: expected q=%0d actual q=%0d at time %0t (rst=%b load=%b en=%b d=%0d)",
               what, exp, q, $time, rst, load, en, d);
      $finish;
    end
  endtask

  // Drive on the falling edge, sample on the next falling edge.
  task step(input logic r, input logic l, input logic e, input logic [3:0] v, input string what);
    rst = r; load = l; en = e; d = v;
    #1 check({what, " (q changed without a clock edge)"});
    @(posedge clk);
    if (r)      begin exp = 4'd0; known = 1; end
    else if (l) begin exp = v;    known = 1; end
    else if (e) exp = exp + 4'd1;
    @(negedge clk);
    check(what);
  endtask

  initial begin
    @(negedge clk);
    step(1, 0, 0, 4'd0,  "reset");
    repeat (3)  step(0, 0, 1, 4'd0, "count");
    repeat (3)  step(0, 0, 0, 4'd9, "hold");
    step(0, 1, 0, 4'd14, "load while disabled");
    step(0, 0, 1, 4'd0,  "count to 15");
    step(0, 0, 1, 4'd0,  "wrap 15 to 0");
    step(0, 1, 1, 4'd7,  "load beats enable");
    step(1, 1, 1, 4'd5,  "reset beats load and enable");
    step(0, 1, 0, 4'd10, "load");
    step(1, 0, 1, 4'd0,  "reset beats enable");
    repeat (18) step(0, 0, 1, 4'd0, "full cycle");
    step(0, 1, 0, 4'd3,  "load before reset");
    step(1, 0, 0, 4'd0,  "reset while disabled");
    repeat (200) step($urandom % 8 == 0, $urandom % 4 == 0, $urandom % 2, $urandom % 16, "random");
    $display("PASS: counter_tb all checks passed");
    $finish;
  end

  initial begin
    #100000;
    $display("FAIL: testbench timeout at time %0t", $time);
    $finish;
  end
endmodule
