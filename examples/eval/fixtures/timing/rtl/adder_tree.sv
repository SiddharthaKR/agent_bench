module adder_tree (
    input  logic        clk,
    input  logic        in_valid,
    input  logic [15:0] a0, a1, a2, a3, a4, a5, a6, a7,
    output logic        out_valid,
    output logic [18:0] sum
);
    logic [15:0] r0, r1, r2, r3, r4, r5, r6, r7;
    logic [1:0]  v;

    always_ff @(posedge clk) begin
        r0 <= a0; r1 <= a1; r2 <= a2; r3 <= a3;
        r4 <= a4; r5 <= a5; r6 <= a6; r7 <= a7;
        v[0] <= in_valid;

        sum  <= r0 + r1 + r2 + r3 + r4 + r5 + r6 + r7;
        v[1] <= v[0];
    end

    assign out_valid = v[1];
endmodule
