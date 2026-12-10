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
    logic [2:0] state_next;
    logic hit_next;

    // Combinational logic for next state and hit detection
    always_comb begin
        // Default assignments to avoid latches
        state_next = S0;
        hit_next = 1'b0;
        
        case (state)
            S0: begin
                state_next = bit_in ? S1 : S0;
            end
            S1: begin
                state_next = bit_in ? S1 : S2;
            end
            S2: begin
                state_next = bit_in ? S3 : S0;
            end
            S3: begin
                state_next = bit_in ? S4 : S0;
                // Detect transition into S4 (match)
                if (bit_in == 1'b1) begin
                    hit_next = 1'b1;
                end
            end
            S4: begin
                state_next = bit_in ? S1 : S2;
            end
            default: begin
                state_next = S0;
            end
        endcase
    end

    // Sequential logic for state and hit registration
    always_ff @(posedge clk) begin
        if (rst) begin
            state <= S0;
            hit <= 1'b0;
        end else begin
            state <= state_next;
            hit <= hit_next;
        end
    end
endmodule
