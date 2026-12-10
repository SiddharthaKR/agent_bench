module acc_fsm_retry #(
    parameter int T = 4
) (
    input  logic clk,
    input  logic rst,
    input  logic req,
    input  logic ack,
    output logic busy,
    output logic ok,
    output logic err
);
    logic [7:0] n;

    initial begin
        busy = 1'b0;
        ok   = 1'b0;
        err  = 1'b0;
        n    = 8'd0;
    end

    always_ff @(posedge clk) begin
        if (rst) begin
            busy <= 1'b0;
            ok   <= 1'b0;
            err  <= 1'b0;
            n    <= 8'd0;
        end else begin
            ok  <= 1'b0;
            err <= 1'b0;
            if (!busy) begin
                if (req) begin busy <= 1'b1; n <= 8'd1; end
            end else begin
                if (ack && n < T) begin
                    ok   <= 1'b1;
                    busy <= 1'b0;
                end else if (n == T) begin
                    err  <= 1'b1;
                    busy <= 1'b0;
                end else begin
                    n <= n + 8'd1;
                end
            end
        end
    end
endmodule
