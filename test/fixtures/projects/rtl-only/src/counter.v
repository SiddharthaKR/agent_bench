module counter (input clk, input reset, output reg [7:0] q);
    always @(posedge clk) q <= reset ? 8'd0 : q + 1;
endmodule
