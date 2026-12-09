module TopModule (
    input  [7:0] a,
    input  [7:0] b,
    output [7:0] s,
    output overflow
);

    // Perform 8-bit addition. The result of the addition will be 9 bits wide
    // to capture the potential overflow bit.
    wire [8:0] sum_result;
    assign sum_result = {1'b0, a} + {1'b0, b};

    // The 8-bit result is the lower 8 bits of the sum
    assign s = sum_result[7:0];

    // Overflow detection for signed addition:
    // Overflow occurs if the carry into the most significant bit (MSB)
    // is different from the carry out of the MSB.
    // In 2's complement addition, overflow happens if:
    // 1. Adding two positive numbers yields a negative result (MSB changes from 0 to 1)
    // 2. Adding two negative numbers yields a positive result (MSB changes from 1 to 0)
    //
    // A simpler way using the sum_result:
    // Overflow occurs if the sign bits of the operands are the same, but the sign bit of the result is different.
    // Sign bit of a: a[7]
    // Sign bit of b: b[7]
    // Sign bit of s: s[7] (which is sum_result[7])
    // Carry into MSB (C_in): sum_result[8] (the 9th bit)
    // Carry out of MSB (C_out): This is implicitly handled by the 9-bit addition, but we check the sign change.

    // Standard overflow check: (A_sign == B_sign) AND (A_sign != S_sign)
    // A_sign == B_sign is (a[7] == b[7])
    // A_sign != S_sign is (a[7] != s[7])
    assign overflow = (a[7] == b[7]) & (a[7] != s[7]);

endmodule
