module d2_edge_tick #(
    parameter int PERIOD = 3
) (
    input  logic clk,
    input  logic rst,
    input  logic en,
    output logic tick
);
    logic [3:0] cnt;

    initial begin
        cnt  = 4'd0;
        tick = 1'b0;
    end

    always_ff @(posedge clk) begin
        if (rst) begin
            cnt  <= 4'd0;
            tick <= 1'b0;
        end else if (!en) begin
            tick <= 1'b0;
        end else if (cnt == PERIOD - 1) begin
            cnt  <= 4'd0;
            tick <= 1'b1;
        end else begin
            cnt  <= cnt + 4'd1;
            tick <= 1'b0;
        end
    end
endmodule
