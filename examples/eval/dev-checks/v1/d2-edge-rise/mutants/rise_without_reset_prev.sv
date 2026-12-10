// Edge detection corrected, but the previous sample keeps its value across reset.
module d2_edge_rise (input logic clk, input logic rst, input logic din, output logic rise);
    logic prev;
    initial begin prev = 1'b0; rise = 1'b0; end
    always_ff @(posedge clk) begin
        if (rst) rise <= 1'b0;
        else rise <= din & ~prev;
        prev <= din;
    end
endmodule
