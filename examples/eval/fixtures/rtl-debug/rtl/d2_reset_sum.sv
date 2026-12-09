module d2_reset_sum (
    input  logic       clk,
    input  logic       rst,
    input  logic       en,
    input  logic [7:0] din,
    output logic [9:0] result,
    output logic       done
);
    logic [9:0] sum;
    logic [1:0] cnt;

    initial begin
        sum    = 10'd0;
        cnt    = 2'd0;
        result = 10'd0;
        done   = 1'b0;
    end

    always_ff @(posedge clk) begin
        done <= 1'b0;
        if (rst) begin
            sum    <= 10'd0;
            result <= 10'd0;
        end else if (en) begin
            if (cnt == 2'd3) begin
                result <= sum + din;
                sum    <= 10'd0;
                cnt    <= 2'd0;
                done   <= 1'b1;
            end else begin
                sum <= sum + din;
                cnt <= cnt + 2'd1;
            end
        end
    end
endmodule
