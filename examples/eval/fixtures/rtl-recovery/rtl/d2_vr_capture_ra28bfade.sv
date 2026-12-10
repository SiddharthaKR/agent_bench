module d2_vr_capture (
    input  logic       clk,
    input  logic       rst,
    input  logic       s_valid,
    output logic       s_ready,
    input  logic [7:0] s_data,
    output logic       m_valid,
    input  logic       m_ready,
    output logic [7:0] m_data
);
    // Internal register to hold the data once accepted
    reg [7:0] m_data_reg;

    // s_ready logic: ready if empty (!m_valid) or destination is ready (m_ready)
    assign s_ready = !m_valid || m_ready;

    always_ff @(posedge clk) begin
        if (rst) begin
            m_valid <= 1'b0;
            m_data_reg <= 8'h00;
        end else begin
            // Acceptance: s_valid && s_ready
            if (s_valid && s_ready) begin
                m_data_reg <= s_data; // Latch accepted data
                m_valid <= 1'b1;      // Assert valid
            end 
            // Consumption: m_ready && m_valid
            else if (m_ready && m_valid) begin
                m_valid <= 1'b0;      // Deassert valid after consumption
            end
            // Idle state: Keep m_valid low if no acceptance/consumption happens
            else begin
                m_valid <= 1'b0;
            end
        end
    end

    // Output data is the latched data when m_valid is high
    assign m_data = m_data_reg;

endmodule
