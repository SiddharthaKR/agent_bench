module TopModule (
    input clk,
    input a,
    input b,
    output out_assign,
    output out_always_comb,
    output out_always_ff
);

    // Implementation using assign statement (Combinational)
    assign out_assign = a ^ b;

    // Implementation using always_comb block (Combinational)
    always @(*) begin
        out_always_comb = a ^ b;
    end

    // Implementation using always_ff block (Sequential - Flip-Flop)
    always @(posedge clk) begin
        out_always_ff <= a ^ b;
    end

endmodule
