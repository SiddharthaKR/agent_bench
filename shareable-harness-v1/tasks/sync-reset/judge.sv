module tb;
  reg clk = 0, reset = 0, d = 0;
  wire q;
  integer n, errors = 0;
  reg expected;
  TopModule dut(.clk(clk), .reset(reset), .d(d), .q(q));

  initial begin
    for (n = 0; n < 32; n = n + 1) begin
      reset = n[0];
      d = n[1] ^ n[0];
      #3 if (n > 0 && q !== expected) errors = errors + 1;
      clk = 1;
      expected = reset ? 1'b0 : d;
      #1 if (q !== expected) errors = errors + 1;
      clk = 0;
    end
    $display("Mismatches: %0d in 63 samples", errors);
    $finish;
  end
endmodule
