// Correct en guards, but a 1 in the middle of an attempt no longer starts a fresh attempt.
module d2_fsm_lock (
    input logic clk, input logic rst, input logic en, input logic relock,
    input logic [1:0] digit, output logic open
);
    localparam logic [1:0] S0 = 2'd0, S1 = 2'd1, S2 = 2'd2, OPEN = 2'd3;
    logic [1:0] state;
    always_ff @(posedge clk) begin
        if (rst) state <= S0;
        else case (state)
            S0:   if (en) state <= (digit == 2'd1) ? S1 : S0;
            S1:   if (en) state <= (digit == 2'd3) ? S2 : S0;
            S2:   if (en) state <= (digit == 2'd2) ? OPEN : S0;
            OPEN: if (relock) state <= S0;
            default: state <= S0;
        endcase
    end
    assign open = (state == OPEN);
endmodule
