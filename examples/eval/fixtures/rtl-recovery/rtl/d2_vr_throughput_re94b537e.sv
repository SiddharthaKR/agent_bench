module d2_vr_throughput (
    input  logic       clk,
    input  logic       rst,
    input  logic       s_valid,
    output logic       s_ready,
    input  logic [7:0] s_data,
    output logic       m_valid,
    input  logic       m_ready,
    output logic [7:0] m_data
);
    // s_ready must be high whenever the stage is empty (!m_valid) or m_ready is high.
    assign s_ready = (!m_valid) | m_ready;

    always_ff @(posedge clk) begin
        if (rst) begin
            m_valid <= 1'b0;
        end else if (s_valid && s_ready && !m_valid) begin // Accept only if empty
            m_valid <= 1'b1;
            m_data  <= s_data;
        end else if (m_ready) begin // Consume if sink is ready
            m_valid <= 1'b0;
        end
    end
endmodule
