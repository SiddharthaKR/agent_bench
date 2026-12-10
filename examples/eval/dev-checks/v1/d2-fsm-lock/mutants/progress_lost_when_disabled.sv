// Mid-code progress is dropped on en-low cycles; restarts and start-state guards are correct.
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
            S1:   if (en) state <= (digit == 2'd3) ? S2 : (digit == 2'd1) ? S1 : S0; else state <= S0;
            S2:   if (en) state <= (digit == 2'd2) ? OPEN : (digit == 2'd1) ? S1 : S0; else state <= S0;
            OPEN: if (relock) state <= S0;
        endcase
    end
    assign open = (state == OPEN);
endmodule
