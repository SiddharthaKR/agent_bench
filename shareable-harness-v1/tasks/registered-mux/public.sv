module tb;
  reg clk = 0, sel = 0;
  reg [7:0] a = 8'h12, b = 8'h34;
  wire [7:0] q;
  TopModule dut(.clk(clk), .sel(sel), .a(a), .b(b), .q(q));

  initial begin
    #5 clk = 1;
    #1 if (q !== 8'h12) $fatal(1, "select=0 captures a at the rising edge");
    $display("Mismatches: 0 in 1 samples");
    $finish;
  end
endmodule
