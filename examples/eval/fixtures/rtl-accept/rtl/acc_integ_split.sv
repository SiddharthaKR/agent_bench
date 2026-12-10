module acc_pair_core #(
    parameter int W = 8
) (
    input  logic             clk,
    input  logic [W-1:0]     a,
    input  logic [W-1:0]     b,
    output logic [2*W-1:0]   res
);
    always_ff @(posedge clk) res <= {a + b, a - b};
endmodule

module acc_integ_split_top #(
    parameter int W = 8
) (
    input  logic         clk,
    input  logic [W-1:0] a,
    input  logic [W-1:0] b,
    output logic [W-1:0] sum,
    output logic [W-1:0] diff
);
    logic [2*W-1:0] res;

    acc_pair_core #(.W(W)) u_core (
        .clk(clk),
        .a(a),
        .b(b),
        .res(res)
    );

    assign sum  = res[W-1:0];
    assign diff = res[2*W-1:W];
endmodule
