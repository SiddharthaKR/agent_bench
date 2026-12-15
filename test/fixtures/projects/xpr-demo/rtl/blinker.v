module blinker #(parameter DIV = 24) (
    input  wire clk,
    input  wire rst,
    output wire led
);
    reg [DIV-1:0] cnt;
    always @(posedge clk) cnt <= rst ? 0 : cnt + 1;
    assign led = cnt[DIV-1];
endmodule
