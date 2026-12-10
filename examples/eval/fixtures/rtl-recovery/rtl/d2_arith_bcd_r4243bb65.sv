module d2_arith_bcd (
    input  logic       clk,
    input  logic [3:0] a,
    input  logic [3:0] b,
    input  logic       cin,
    output logic [3:0] sum,
    output logic       cout
);
    logic [4:0] s;
    assign s = a + b + cin;

    always_ff @(posedge clk) begin
        if (s > 5'd15) begin
            // If sum > 15 (i.e., 16 or more), the result is > 9.
            // The correct BCD sum is (s - 16) + 10, which is s - 6.
            // Since s is 5 bits, s-16 is s[3:0] - 16 (conceptually).
            // A simpler way is to use modulo arithmetic or direct logic.
            // If s >= 16, the BCD sum is s - 10 (if s=16, sum=6, cout=1). Wait, this is wrong.
            // Example: 9 + 8 + 1 = 18 (decimal). s = 18 (10010). 
            // BCD sum should be 8, cout=1.
            // If s = 18 (10010), s[3:0] = 0010 (2). This is wrong.
            
            // When s >= 16, we need to subtract 10 (01010) from s to get the BCD sum, and set cout=1.
            // s - 10 = s - (8 + 2) = s - 8 - 2.
            // Since s is 5 bits, s[4] is the carry bit.
            
            // If s >= 16 (s[4] is 1 and s[3:0] >= 0):
            // BCD Sum = s - 10
            // cout = 1
            
            sum  <= s - 5'd10;
            cout <= 1'b1;
        end else begin
            // If s <= 15, the result is a valid BCD digit.
            sum  <= s[3:0];
            cout <= 1'b0;
        end
    end
endmodule