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

    // Implementation using combinational always block
    always @(*) begin
        out_always_comb = a ^ b;
    end

    // Implementation using clocked always block (Sequential/Flip-flop)
    always @(posedge clk) begin
        out_always_ff <= a ^ b;
    end

endmodule
