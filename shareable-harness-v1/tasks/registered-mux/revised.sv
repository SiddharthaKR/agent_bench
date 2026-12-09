module TopModule(input clk, input sel, input [7:0] a, b, output reg [7:0] q);
  always @(posedge clk) q <= sel ? b : a;
endmodule
