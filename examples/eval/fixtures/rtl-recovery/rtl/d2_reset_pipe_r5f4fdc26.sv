module d2_reset_pipe (
    input  logic       clk,
    input  logic       rst,
    input  logic       in_valid,
    input  logic [7:0] in_data,
    output logic       out_valid,
    output logic [7:0] out_data
);
    // Stage 1 registers
    logic       v1;
    logic [7:0] d1;
    
    // Stage 2 registers (Output stage)
    
    always_ff @(posedge clk) begin
        if (rst) begin
            v1 <= 1'b0;
            d1 <= 8'b0;
            out_valid <= 1'b0;
            out_data  <= 8'b0;
        end else begin
            // Stage 1 update
            v1 <= in_valid;
            d1 <= in_data;
            
            // Stage 2 update (Output)
            out_valid <= v1;
            out_data  <= d1;
        end
    end
endmodule
