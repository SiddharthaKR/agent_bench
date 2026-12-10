module d2_reset_pipe (
    input  logic       clk,
    input  logic       rst,
    input  logic       in_valid,
    input  logic [7:0] in_data,
    output logic       out_valid,
    output logic [7:0] out_data
);
    // Pipeline stages: Stage 1 (v1, d1), Stage 2 (v2, d2)
    // Latency is 2 cycles: Input at T0 -> Output at T2

    // State registers for pipeline stages
    logic       v1_reg, v2_reg; // Valid flags
    logic [7:0] d1_reg, d2_reg; // Data

    // Control signals to manage reset propagation
    logic       reset_v1, reset_v2;

    // Stage 1 registers
    always_ff @(posedge clk)
    begin
        if (rst)
            v1_reg <= 1'b0;
        else
            v1_reg <= in_valid;
        d1_reg <= in_data;
    end

    // Stage 2 registers
    always_ff @(posedge clk)
    begin
        if (rst)
            v2_reg <= 1'b0;
        else
            v2_reg <= v1_reg;
        d2_reg <= d1_reg;
    end

    // Output logic
    // The output is driven by Stage 2 registers (v2_reg, d2_reg)
    // The reset must clear all in-flight data and prevent any output after reset.
    // If rst is high, v2_reg is cleared, so out_valid/out_data will be cleared.
    // If rst is low, the pipeline flows normally.
    assign out_valid = v2_reg;
    assign out_data  = d2_reg;

endmodule