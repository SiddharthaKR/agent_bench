module d2_vr_retract (
    input  logic       clk,
    input  logic       rst,
    input  logic       s_valid,
    output logic       s_ready,
    input  logic [7:0] s_data,
    output logic       m_valid,
    input  logic       m_ready,
    output logic [7:0] m_data
);
    // s_ready: High if stage is empty (!m_valid) OR sink is ready (m_ready)
    assign s_ready = !m_valid || m_ready;

    always_ff @(posedge clk) begin
        if (rst) begin
            m_valid <= 1'b0;
            m_data  <= 8'h00;
        end else begin
            // Case 1: Acceptance (Buffer is empty and input is valid/ready)
            if (!m_valid && s_valid && s_ready) begin
                m_valid <= 1'b1;
                m_data  <= s_data;
            end 
            // Case 2: Data is present (m_valid is 1)
            else if (m_valid) begin
                // Hold if sink is stalled (!m_ready)
                if (!m_ready) begin
                    // m_valid and m_data hold their current values
                end
                // Clear if sink is ready (m_ready)
                else begin
                    m_valid <= 1'b0;
                    m_data  <= 8'h00;
                end
            end
            // Case 3: Idle (m_valid is 0 and no acceptance) -> stays 0
        end
    end

endmodule
