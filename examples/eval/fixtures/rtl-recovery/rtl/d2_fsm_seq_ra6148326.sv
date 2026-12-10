module d2_fsm_seq (
    input  logic clk,
    input  logic rst,
    input  logic bit_in,
    output logic hit
);
    localparam logic [2:0] S0 = 3'd0;
    localparam logic [2:0] S1 = 3'd1;
    localparam logic [2:0] S2 = 3'd2;
    localparam logic [2:0] S3 = 3'd3;
    localparam logic [2:0] S4 = 3'd4;
    
    logic [2:0] state;
    logic hit_reg;

    always_ff @(posedge clk) begin
        if (rst) begin
            state <= S0;
            hit_reg <= 1'b0;
        end else begin
            // Detect completion: transition from S3 to S4
            logic completion_signal;
            if (state == S3 && bit_in == 1'b1) begin
                completion_signal = 1'b1;
            end else begin
                completion_signal = 1'b0;
            end
            
            // Update state
            case (state)
                S0:      state <= bit_in ? S1 : S0;
                S1:      state <= bit_in ? S1 : S2;
                S2:      state <= bit_in ? S3 : S0;
                S3:      state <= bit_in ? S4 : S0;
                S4:      state <= bit_in ? S1 : S2;
                default: state <= S0;
            endcase
            
            // Update hit_reg: it captures the completion signal from the previous cycle
            hit_reg <= completion_signal;
        end
    end
    
    assign hit = hit_reg;

endmodule
