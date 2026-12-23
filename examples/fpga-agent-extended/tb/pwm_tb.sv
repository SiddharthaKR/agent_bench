`timescale 1ns/1ns
module pwm_tb;
  logic clk = 0, rst = 1;
  logic [4:0] duty = 0;
  logic out;
  logic exp = 0;
  int k = 0, held = 0;

  pwm dut (.clk(clk), .rst(rst), .duty(duty), .out(out));

  always #5 clk = ~clk;

  // Drive on the falling edge, sample on the next falling edge.
  task step(input logic r, input logic [4:0] v, input string what);
    rst = r; duty = v;
    @(posedge clk);
    if (r) begin k = 0; exp = 0; end
    else begin
      if (k == 0) held = v;
      exp = k < held;
      k = (k + 1) % 16;
    end
    @(negedge clk);
    if (out !== exp) begin
      $display("FAIL: %s: expected out=%b actual out=%b at time %0t (rst=%b duty=%0d cycle=%0d)",
               what, exp, out, $time, rst, duty, (k + 15) % 16);
      $finish;
    end
  endtask

  initial begin
    @(negedge clk);
    repeat (3)  step(1, 5'd9, "reset");
    repeat (32) step(0, 5'd4, "duty 4");
    repeat (32) step(0, 5'd0, "duty 0");
    repeat (32) step(0, 5'd16, "duty 16");
    repeat (32) step(0, 5'd31, "duty 31");
    repeat (5)  step(0, 5'd12, "change during a period");
    repeat (27) step(0, 5'd2, "change during a period");
    repeat (7)  step(0, 5'd8, "before reset");
    repeat (2)  step(1, 5'd8, "reset mid-period");
    repeat (32) step(0, 5'd8, "after reset");
    repeat (400) step($urandom % 40 == 0, $urandom % 32, "random");
    $display("PASS: pwm_tb all checks passed");
    $finish;
  end

  initial begin
    #100000;
    $display("FAIL: testbench timeout at time %0t", $time);
    $finish;
  end
endmodule
