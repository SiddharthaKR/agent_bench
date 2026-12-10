// Edge detection corrected (one pulse per rising edge) but rise is registered one cycle late.
module d2_edge_rise (input logic clk, input logic rst, input logic din, output logic rise);
    logic prev, pulse;
    initial begin prev = 1'b0; pulse = 1'b0; rise = 1'b0; end
    always_ff @(posedge clk) begin
        if (rst) begin prev <= 1'b0; pulse <= 1'b0; rise <= 1'b0; end
        else begin pulse <= din & ~prev; rise <= pulse; prev <= din; end
    end
endmodule
