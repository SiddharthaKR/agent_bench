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
            // prev captures D_{N-1}
            prev  <= din_q;
            // din_q captures D_N
            din_q <= din;
            // rise detects D_N & ~D_{N-1}
            rise  <= din & ~prev;
        end
    end
endmodule
