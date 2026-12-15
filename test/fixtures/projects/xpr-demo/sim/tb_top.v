module tb_top;
    reg clk_in = 0, rst_n = 0;
    wire led;
    top dut (.clk_in(clk_in), .rst_n(rst_n), .led(led));
    always #5 clk_in = ~clk_in;
endmodule
