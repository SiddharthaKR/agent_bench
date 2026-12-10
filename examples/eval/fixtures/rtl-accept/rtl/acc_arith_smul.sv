module acc_arith_smul #(
    parameter int W = 6
) (
    input  logic                  clk,
    input  logic signed [W-1:0]   a,
    input  logic        [W-1:0]   b,
    output logic signed [2*W-1:0] p
);
    initial p = '0;

    always_ff @(posedge clk) p <= a * b;
endmodule
