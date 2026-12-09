module tb;
  reg clk = 0, sel = 0;
  reg [7:0] a = 0, b = 0;
  wire [7:0] q;
  integer n, errors = 0;
  reg [7:0] expected;
  TopModule dut(.clk(clk), .sel(sel), .a(a), .b(b), .q(q));

  initial begin
    for (n = 0; n < 256; n = n + 1) begin
      sel = n[0];
      a = n ^ 8'h53;
      b = n ^ 8'hda;
      #3 if (n > 0 && q !== expected) errors = errors + 1;
      expected = sel ? b : a;
      clk = 1;
      #1 if (q !== expected) errors = errors + 1;
      clk = 0;
    end
    $display("Mismatches: %0d in 511 samples", errors);
    $finish;
  end
endmodule
