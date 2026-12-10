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
    logic open_reg; // Register to hold the open signal persistently

    always_ff @(posedge clk) begin
        if (rst) begin
            state <= S0;
            open_reg <= 1'b0;
        end else begin
            // State transition logic
            case (state)
                S0:   if (en) state <= (digit == 2'd1) ? S1 : S0;
                S1:   if (en) state <= (digit == 2'd3) ? S2 : (digit == 2'd1) ? S1 : S0;
                S2:   if (en) state <= (digit == 2'd2) ? OPEN : (digit == 2'd1) ? S1 : S0;
                OPEN: if (relock) state <= S0;
            endcase
            
            // Open signal logic: stays high until relock is high on a clock edge
            if (relock) begin
                open_reg <= 1'b0; // Reset open when relock is asserted
            end else if (state == OPEN) begin
                open_reg <= 1'b1; // Keep open high when in OPEN state and relock is low
            end else begin
                open_reg <= 1'b0; // Otherwise, keep it low
            end
        end
    end

    assign open = open_reg;
endmodule
