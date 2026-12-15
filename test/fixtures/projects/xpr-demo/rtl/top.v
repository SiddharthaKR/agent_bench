module top (
    input  wire clk_in,
    input  wire rst_n,
    output wire led
);
    wire clk_100;
    wire locked;
    reg  sync_rst;

    clk_wiz_0 u_clk (.clk_in1(clk_in), .clk_out1(clk_100), .locked(locked));

    always @(posedge clk_100) sync_rst <= ~(rst_n & locked);

    blinker #(.DIV(24)) u_blink (.clk(clk_100), .rst(sync_rst), .led(led));
endmodule
