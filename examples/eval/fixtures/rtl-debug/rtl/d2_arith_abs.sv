module d2_arith_abs #(
    parameter int W = 8
) (
    input  logic                clk,
    input  logic signed [W-1:0] a,
    output logic signed [W-1:0] y
);
    localparam logic signed [W-1:0] MAX = {1'b0, {(W-1){1'b1}}};
    localparam logic signed [W-1:0] MIN = {1'b1, {(W-1){1'b0}}};

    always_ff @(posedge clk) begin
        y <= a[W-1] ? -a : a;
    end
endmodule
