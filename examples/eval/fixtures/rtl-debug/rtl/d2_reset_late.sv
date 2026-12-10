module d2_reset_late (
    input  logic       clk,
    input  logic       rst,
    input  logic       en,
    input  logic [7:0] din,
    output logic [7:0] acc
);
    logic rst_q;

    initial begin
        rst_q = 1'b0;
        acc   = 8'd0;
    end

    always_ff @(posedge clk) begin
        rst_q <= rst;
        if (rst_q) begin
            acc <= 8'd0;
        end else if (en) begin
            acc <= acc + din;
        end
    end
endmodule
