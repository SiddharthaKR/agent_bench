module stuck_fsm (
    input  logic clk,
    input  logic rst,
    input  logic start,
    input  logic last,
    input  logic ack,
    output logic busy,
    output logic done
);
    typedef enum logic [1:0] {IDLE, RUN, DONE} state_t;
    state_t state;

    always_ff @(posedge clk) begin
        if (rst)
            state <= IDLE;
        else begin
            unique case (state)
                IDLE: if (start) state <= RUN;
                RUN:  if (last)  state <= DONE;
                DONE: if (ack)   state <= DONE;
                default:         state <= IDLE;
            endcase
        end
    end

    always_comb begin
        busy = state == RUN;
        done = state == DONE;
    end
endmodule
