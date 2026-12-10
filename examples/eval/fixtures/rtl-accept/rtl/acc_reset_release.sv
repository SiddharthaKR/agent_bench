module acc_reset_release #(
    parameter int HOLD = 3
) (
    input  logic clk,
    input  logic rst_in,
    output logic rst_out
);
    logic [7:0] cnt;

    initial begin
        cnt     = 8'd0;
        rst_out = 1'b1;
    end

    always_ff @(posedge clk) begin
        if (rst_in) begin
            rst_out <= 1'b1;
        end else begin
            if (cnt < HOLD) cnt <= cnt + 8'd1;
            rst_out <= (cnt + 1 < HOLD);
        end
    end
endmodule
