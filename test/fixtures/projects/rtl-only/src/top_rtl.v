module top_rtl (input clk, input rst_n, output [7:0] a, output [7:0] b);
    wire reset = ~rst_n;
    counter c0 (.clk(clk), .reset(reset), .q(a));
    counter c1 (.clk(clk), .reset(reset), .q(b));
endmodule
