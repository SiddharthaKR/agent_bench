module d2_sat_add #(
    parameter int W = 8
) (
    input  logic                clk,
    input  logic signed [W-1:0] a,
    input  logic signed [W-1:0] b,
    output logic signed [W-1:0] y
);
    localparam logic signed [W-1:0] MAX = {1'b0, {(W-1){1'b1}}};
    localparam logic signed [W-1:0] MIN = {1'b1, {(W-1){1'b0}}};

    logic signed [W:0] s;
    assign s = a + b;

    always_ff @(posedge clk) begin
        if (s > MAX)
            y <= MAX;
        else
            y <= s[W-1:0];
    end
endmodule
