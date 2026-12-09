module TopModule (
    input a,
    input b,
    output out_assign,
    output out_alwaysblock
);

    // Implementation using assign statement (AND gate)
    assign out_assign = a & b;

    // Implementation using combinational always block (AND gate)
    reg out_alwaysblock_reg; // Internal register to hold the value
    always @(*) begin
        out_alwaysblock_reg = a & b;
    end
    assign out_alwaysblock = out_alwaysblock_reg; // Assign the register value to the output port

endmodule
