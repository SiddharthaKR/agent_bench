// Port skeleton only. Write the capture and replay module described in TASK.md.
module stream_capture #(
    parameter integer DEPTH = 1024
) (
    input  wire        clk,
    input  wire        rst,
    input  wire        s_valid,
    output wire        s_ready,
    input  wire [15:0] s_data,
    output wire        m_valid,
    input  wire        m_ready,
    output wire [15:0] m_data
);
endmodule
