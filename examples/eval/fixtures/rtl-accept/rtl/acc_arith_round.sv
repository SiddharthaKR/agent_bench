module acc_arith_round #(
    parameter int W = 8,
    parameter int K = 2
) (
    input  logic                clk,
    input  logic signed [W-1:0] a,
    output logic signed [W-1:0] y
);
    initial y = '0;

    always_ff @(posedge clk) y <= a >>> K;
endmodule
