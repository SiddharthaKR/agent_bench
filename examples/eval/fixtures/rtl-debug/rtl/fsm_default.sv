module fsm_default (
    input  logic clk,
    input  logic rst,
    input  logic start,
    input  logic done_i,
    output logic active,
    output logic ready
);
    localparam logic [1:0] IDLE = 2'b00;
    localparam logic [1:0] WORK = 2'b01;
    localparam logic [1:0] WAIT = 2'b10;

    logic [1:0] state;

    always_ff @(posedge clk) begin
        if (rst)
            state <= IDLE;
        else begin
            case (state)
                IDLE: if (start)  state <= WORK;
                WORK: if (done_i) state <= WAIT;
                WAIT:             state <= IDLE;
            endcase
        end
    end

    always_comb begin
        ready  = (state == IDLE);
        active = (state == WORK);
    end
endmodule
