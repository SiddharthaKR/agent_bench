module d2_edge_rise (
    input  logic clk,
    input  logic rst,
    input  logic din,
    output logic rise
);
    logic din_q;
    logic prev;

    initial begin
        din_q = 1'b0;
        prev  = 1'b0;
        rise  = 1'b0;
    end

    always_ff @(posedge clk) begin
        if (rst) begin
            din_q <= 1'b0;
            prev  <= 1'b0;
            rise  <= 1'b0;
        end else begin
            din_q <= din;
            prev  <= din_q;
            rise  <= din & ~prev;
        end
    end
endmodule
