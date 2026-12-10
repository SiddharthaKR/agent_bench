module d2_vr_skew (
    input  logic       clk,
    input  logic       rst,
    input  logic       s_valid,
    output logic       s_ready,
    input  logic [7:0] s_data,
    output logic       m_valid,
    input  logic       m_ready,
    output logic [7:0] m_data
);
    logic [7:0] d_q;

    initial begin
        m_valid = 1'b0;
        m_data  = 8'd0;
        d_q     = 8'd0;
    end

    assign s_ready = !m_valid || m_ready;

    always_ff @(posedge clk) begin
        d_q <= s_data;
        if (rst) begin
            m_valid <= 1'b0;
        end else if (s_valid && s_ready) begin
            m_valid <= 1'b1;
            m_data  <= d_q;
        end else if (m_ready) begin
            m_valid <= 1'b0;
        end
    end
endmodule
