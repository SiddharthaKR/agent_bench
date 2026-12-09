module TopModule (
    input a,
    input b,
    output out_assign,
    output out_alwaysblock
);

    // Implementation using assign statement (AND gate)
    assign out_assign = a & b;

    // Implementation using combinational always block (AND gate)
    always @(a or b) begin
        out_alwaysblock = a & b;
    end

endmodule
