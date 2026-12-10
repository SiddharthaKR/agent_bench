module d2_edge_glitch #(
    parameter int N = 3
) (
    input  logic clk,
    input  logic rst,
    input  logic din,
    output logic dout
);
    logic [3:0] cnt;

    initial begin
        cnt  = 4'd0;
        dout = 1'b0;
    end

    always_ff @(posedge clk) begin
        if (rst) begin
            cnt  <= 4'd0;
            dout <= 1'b0;
        end else if (din != dout) begin
            if (cnt == N - 1) begin
                dout <= din;
                cnt  <= 4'd0;
            end else begin
                cnt <= cnt + 4'd1;
            end
        end
    end
endmodule
