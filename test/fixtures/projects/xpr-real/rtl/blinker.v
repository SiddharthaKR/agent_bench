module blinker (input wire clk, input wire rst_n, output wire led);
    reg [24:0] cnt;
    always @(posedge clk) cnt <= rst_n ? cnt + 1 : 0;
    assign led = cnt[24];
endmodule
