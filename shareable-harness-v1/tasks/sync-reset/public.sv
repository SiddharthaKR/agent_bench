module tb;
  reg clk = 0, reset = 0, d = 1;
  wire q;
  TopModule dut(.clk(clk), .reset(reset), .d(d), .q(q));

  initial begin
    #5 clk = 1;
    #1 if (q !== 1'b1) $fatal(1, "expected q=1 after sampling d");
    clk = 0;
    #2 reset = 1;
    #1 if (q !== 1'b1) $fatal(1, "q changed when reset rose between clock edges");
    $display("Mismatches: 0 in 2 samples");
    $finish;
  end
endmodule
