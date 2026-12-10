module acc_edge_holdoff #(
    parameter int H = 3
) (
    input  logic clk,
    input  logic rst,
    input  logic evt,
    output logic pulse
);
    logic [7:0] cnt;

    initial begin
        cnt   = 8'd0;
        pulse = 1'b0;
    end

    always_ff @(posedge clk) begin
        if (rst) begin
            cnt   <= 8'd0;
            pulse <= 1'b0;
        end else begin
            pulse <= 1'b0;
            if (cnt != 8'd0) begin
                cnt <= cnt - 8'd1;
            end else if (evt) begin
                pulse <= 1'b1;
                cnt   <= H - 1;
            end
        end
    end
endmodule
