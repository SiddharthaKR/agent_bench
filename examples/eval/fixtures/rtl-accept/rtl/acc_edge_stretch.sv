module acc_edge_stretch #(
    parameter int N = 3
) (
    input  logic clk,
    input  logic rst,
    input  logic trig,
    output logic out
);
    logic [7:0] cnt;

    initial begin
        cnt = 8'd0;
        out = 1'b0;
    end

    always_ff @(posedge clk) begin
        if (rst) begin
            cnt <= 8'd0;
            out <= 1'b0;
        end else if (trig && cnt == 8'd0) begin
            cnt <= N - 1;
            out <= 1'b1;
        end else if (cnt != 8'd0) begin
            cnt <= cnt - 8'd1;
            out <= 1'b1;
        end else begin
            out <= 1'b0;
        end
    end
endmodule
