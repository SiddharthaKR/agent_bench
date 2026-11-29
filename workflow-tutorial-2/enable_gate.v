module enable_gate (
    input a,
    input en,
    output y
);

    assign y = a & en;

endmodule
