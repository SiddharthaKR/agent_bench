module d2_reset_seed #(
    parameter logic [7:0] SEED = 8'hA5
) (
    input  logic       clk,
    input  logic       rst,
    input  logic       en,
    output logic [7:0] q
);
    initial q = SEED;

    always_ff @(posedge clk) begin
        if (rst) begin
            q <= 8'h00;
        end else if (en) begin
            q <= {q[6:0], q[7] ^ q[5] ^ q[4] ^ q[3]};
        end
    end
endmodule
