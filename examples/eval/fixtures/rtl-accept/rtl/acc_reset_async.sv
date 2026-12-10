module acc_reset_async (
    input  logic       clk,
    input  logic       rst,
    input  logic       en,
    output logic [3:0] cnt
);
    logic [3:0] q;

    initial q = 4'd0;

    always_ff @(posedge clk) begin
        if (rst)
            q <= 4'd0;
        else if (en)
            q <= q + 4'd1;
    end

    assign cnt = q;
endmodule
