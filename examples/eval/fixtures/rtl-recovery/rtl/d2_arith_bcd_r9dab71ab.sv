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
            // If s > 15 (i.e., s >= 16), the sum is s - 10, and cout is 1.
            // Since s is at most 9+9+1 = 19 (5'b10011), s-10 will be 0 to 9.
            sum  <= s - 5'd10;
            cout <= 1'b1;
        end else begin
            // If s <= 15, the sum is s, and cout is 0.
            sum  <= s[3:0];
            cout <= 1'b0;
        end
    end
endmodule