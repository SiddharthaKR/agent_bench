module acc_vr_last #(
    parameter int PKT = 4
) (
    input  logic       clk,
    input  logic       rst,
    input  logic       s_valid,
    output logic       s_ready,
    input  logic [7:0] s_data,
    output logic       m_valid,
    input  logic       m_ready,
    output logic [7:0] m_data,
    output logic       m_last
);
    logic [7:0] beat;

    initial beat = 8'd0;

    assign m_valid = s_valid;
    assign m_data  = s_data;
    assign s_ready = m_ready;
    assign m_last  = (beat == PKT - 1);

    always_ff @(posedge clk) begin
        if (rst)
            beat <= 8'd0;
        else if (s_valid)
            beat <= (beat == PKT - 1) ? 8'd0 : beat + 8'd1;
    end
endmodule
