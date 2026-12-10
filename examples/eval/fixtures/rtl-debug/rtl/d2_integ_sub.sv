module d2_integ_sub_core #(
    parameter int W = 8
) (
    input  logic         clk,
    input  logic [W-1:0] x,
    input  logic [W-1:0] y,
    output logic [W-1:0] diff,
    output logic         lt
);
    always_ff @(posedge clk) begin
        diff <= x - y;
        lt   <= (x < y);
    end
endmodule

module d2_integ_sub_top #(
    parameter int W = 8
) (
    input  logic         clk,
    input  logic [W-1:0] a,
    input  logic [W-1:0] b,
    output logic [W-1:0] diff,
    output logic         lt
);
    d2_integ_sub_core #(.W(W)) u_core (
        .clk(clk),
        .x(b),
        .y(a),
        .diff(diff),
        .lt(lt)
    );
endmodule
