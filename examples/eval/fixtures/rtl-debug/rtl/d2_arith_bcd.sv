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
            sum  <= s[3:0] + 4'd6;
            cout <= 1'b1;
        end else begin
            sum  <= s[3:0];
            cout <= 1'b0;
        end
    end
endmodule
