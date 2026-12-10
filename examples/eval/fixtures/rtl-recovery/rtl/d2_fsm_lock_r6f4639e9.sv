module d2_fsm_lock (
    input  logic       clk,
    input  logic       rst,
    input  logic       en,
    input  logic       relock,
    input  logic [1:0] digit,
    output logic       open
);
    localparam logic [1:0] S0 = 2'd0;
    localparam logic [1:0] S1 = 2'd1;
    localparam logic [1:0] S2 = 2'd2;
    localparam logic [1:0] OPEN = 2'd3;
 
    logic [1:0] state;
    logic open_reg;
 
    always_ff @(posedge clk) begin
        if (rst) begin
            state <= S0;
            open_reg <= 1'b0;
        end else begin
            // State transition logic
            case (state)
                S0:   if (en) state <= (digit == 2'd1) ? S1 : S0;
                S1:   state <= (digit == 2'd3) ? S2 : (digit == 2'd1) ? S1 : S0;
                S2:   state <= (digit == 2'd2) ? OPEN : (digit == 2'd1) ? S1 : S0;
                OPEN: if (relock) state <= S0;
            endcase
            
            // Open signal logic: Stays high while in OPEN state, resets on relock
            if (state == OPEN && relock) begin
                open_reg <= 1'b0;
            end else if (state == OPEN) begin
                open_reg <= 1'b1;
            end else begin
                open_reg <= 1'b0;
            end
        end
    end
 
    assign open = open_reg;
endmodule
