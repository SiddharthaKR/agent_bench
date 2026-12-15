module top (input wire clk_in, input wire rst_n, output wire led);
    wire clk_100, locked;
    clk_wiz_0 u_clk (.clk_in1(clk_in), .clk_out1(clk_100), .locked(locked));
    blinker u_blink (.clk(clk_100), .rst_n(rst_n & locked), .led(led));
endmodule
