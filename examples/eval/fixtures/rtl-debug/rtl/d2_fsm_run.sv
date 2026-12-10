module d2_fsm_run #(
    parameter int LEN = 3
) (
    input  logic clk,
    input  logic rst,
    input  logic go,
    output logic busy,
    output logic done
);
    localparam logic [1:0] IDLE = 2'd0;
    localparam logic [1:0] LOAD = 2'd1;
    localparam logic [1:0] RUN = 2'd2;
    localparam logic [1:0] FIN = 2'd3;

    logic [1:0] state;
    logic [7:0] cnt;

    always_ff @(posedge clk) begin
        if (rst) begin
            state <= IDLE;
            cnt <= 8'd0;
        end else begin
            case (state)
                IDLE: if (go) state <= LOAD;
                LOAD: begin
                    cnt <= 8'd0;
                    state <= RUN;
                end
                RUN: begin
                    cnt <= cnt + 8'd1;
                    if (cnt == LEN - 1) state <= FIN;
                end
                default: ;
            endcase
        end
    end

    assign busy = (state == LOAD) || (state == RUN);
    assign done = (state == FIN);
endmodule
