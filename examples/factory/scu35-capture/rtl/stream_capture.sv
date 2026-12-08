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
    // Replace these idle tie-offs with the capture and replay data path.
    assign s_ready = 1'b0;
    assign m_valid = 1'b0;
    assign m_data = 16'b0;
endmodule
