// Placeholder core. Replace with your design; keep port names in sync with board/top.sv.
module top_core (
    input wire clk,
    input wire rst,
    output reg [3:0] count
);
    always @(posedge clk) begin
        if (rst) count <= 4'd0;
        else count <= count + 4'd1;
    end
endmodule
