module d2_gate_fsm (
    input  logic clk,
    input  logic rst,
    input  logic arm,
    input  logic start,
    input  logic stop,
    output logic busy,
    output logic done
);
    localparam logic [1:0] IDLE = 2'd0;
    localparam logic [1:0] ARMED = 2'd1;
    localparam logic [1:0] RUN = 2'd2;
    localparam logic [1:0] FIN = 2'd3;

    logic [1:0] state;

    always_ff @(posedge clk) begin
        if (rst) begin
            state <= IDLE;
        end else begin
            case (state)
                IDLE:  if (arm) state <= ARMED;
                       else if (start) state <= RUN;
                ARMED: if (start) state <= RUN;
                RUN:   if (stop) state <= FIN;
                FIN:   state <= IDLE;
                default: state <= IDLE;
            endcase
        end
    end

    assign busy = (state == RUN);
    assign done = (state == FIN);
endmodule
