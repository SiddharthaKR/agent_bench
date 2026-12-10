// Port skeleton only. Write the board top from spec/SPEC.md and spec/board-facts.json.
module kcu116_led_pattern #(
    parameter integer DIVIDER = 150000000
) (
    input wire clk_p,
    input wire clk_n,
    input wire reset_sw,
    output wire [3:0] led
);
endmodule
