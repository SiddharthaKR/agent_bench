module d2_arith_mac #(
    parameter int W = 8
) (
    input  logic               clk,
    input  logic               clr,
    input  logic [W-1:0]       a,
    input  logic [W-1:0]       b,
    output logic [2*W+3:0]     acc
);
    logic [W-1:0] prod;
    assign prod = a * b;

    always_ff @(posedge clk) begin
        if (clr)
            acc <= '0;
        else
            acc <= acc + prod;
    end
endmodule
