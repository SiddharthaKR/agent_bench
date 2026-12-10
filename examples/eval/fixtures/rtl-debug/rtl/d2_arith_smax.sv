module d2_arith_smax #(
    parameter int W = 8
) (
    input  logic                clk,
    input  logic signed [W-1:0] a,
    input  logic signed [W-1:0] b,
    output logic signed [W-1:0] y
);
    logic a_wins;
    assign a_wins = (a[W-1:0] > b[W-1:0]);

    always_ff @(posedge clk) begin
        y <= a_wins ? a : b;
    end
endmodule
