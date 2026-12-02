module blocking_in_ff (
    input  logic       clk,
    input  logic       rst,
    input  logic       en,
    input  logic [7:0] d,
    output logic [7:0] q
);
    logic [7:0] s0, s1, s2;

    always_ff @(posedge clk) begin
        if (rst) begin
            s0 <= 8'd0;
            s1 <= 8'd0;
            s2 <= 8'd0;
            q  <= 8'd0;
        end else if (en) begin
            s0 = d;
            s1 = s0;
            s2 = s1;
            q  = s2;
        end
    end
endmodule
