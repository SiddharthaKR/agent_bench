module pulse_stretcher #(
    parameter int HOLD_CYCLES = 4
) (
    input  logic clk,
    input  logic rst,
    input  logic trigger,
    output logic active
);
    assign active = 1'b0;
endmodule
