module d2_edge_latch (
    input  logic clk,
    input  logic rst,
    input  logic ev,
    input  logic ack,
    output logic seen
);
    initial seen = 1'b0;

    always_ff @(posedge clk) begin
        if (rst) seen <= 1'b0;
        else if (ack) seen <= 1'b0;
        else if (ev) seen <= 1'b1;
    end
endmodule
