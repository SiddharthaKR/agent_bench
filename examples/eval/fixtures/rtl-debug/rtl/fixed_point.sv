module fixed_point (
    input  logic signed [7:0] a_q17,
    input  logic signed [7:0] b_q17,
    output logic signed [7:0] y_q17
);
    logic signed [15:0] product_q214;

    always_comb begin
        product_q214 = $unsigned(a_q17) * b_q17;
        y_q17 = product_q214 >>> 7;
    end
endmodule
