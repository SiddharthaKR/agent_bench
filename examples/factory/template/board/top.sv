// Placeholder wrapper. Replace <TOP> pins with your board's ports and add the
// clock buffer / synchronizers your board needs (for example IBUFDS for a
// differential clock). Keep module name in sync with checks/build.tcl.
module top (
    input wire clk,
    input wire rst,
    output wire [3:0] led
);
    wire [3:0] count;
    top_core core (.clk(clk), .rst(rst), .count(count));
    assign led = 4'd0;
endmodule
