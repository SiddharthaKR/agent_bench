module TopModule (
    input  wire [7:0] a,
    input  wire [7:0] b,
    output wire [7:0] s,
    output wire overflow
);

    // Widen inputs to 9 bits to capture potential overflow bit
    wire signed [8:0] a_wide = {{1{a[7]}}, a};
    wire signed [8:0] b_wide = {{1{b[7]}}, b};

    // Perform addition in 9 bits
    wire signed [8:0] sum_wide = a_wide + b_wide;

    // The 8-bit result s is the lower 8 bits of the sum
    assign s = sum_wide[7:0];

    // Overflow detection: Overflow occurs if the signs of the operands are the same,
    // but the sign of the result is different.
    // Since we are using 9 bits for the sum, the overflow bit is sum_wide[8].
    // Overflow = (a[7] == b[7]) && (a[7] != sum_wide[8])
    // A simpler check for 2's complement addition:
    // Overflow occurs if (MSB of A == MSB of B) AND (MSB of A != MSB of Sum)
    assign overflow = (a[7] == b[7]) && (a[7] != sum_wide[8]);

endmodule
