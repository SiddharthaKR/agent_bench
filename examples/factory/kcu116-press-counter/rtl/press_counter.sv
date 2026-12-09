module press_counter #(
    parameter integer STABLE_CYCLES = 300000
) (
    input wire clk,
    input wire rst,
    input wire pressed,
    output wire [3:0] count
);
    assign count = 4'd0;
endmodule
