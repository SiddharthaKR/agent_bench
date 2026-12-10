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
    // s_ready is high if the stage is empty (!m_valid) OR if the sink is ready (m_ready).
    // If m_valid is 1, it means a word is present, so s_ready depends on m_ready.
    // If m_valid is 0, the stage is empty, so s_ready is always 1 (unless m_ready is 0, but the spec implies s_ready should be high if empty).
    // The original implementation: assign s_ready = !m_valid || m_ready;
    // If m_valid=1 (full), s_ready = 0 || m_ready = m_ready. Correct.
    // If m_valid=0 (empty), s_ready = 1 || m_ready = 1. Correct.
    assign s_ready = !m_valid || m_ready;

    always_ff @(posedge clk) begin
        if (rst) begin
            m_valid <= 1'b0;
            m_data  <= 8'd0;
        end else begin
            // Case 1: Word acceptance (Stage is empty, input is valid/ready)
            if (!m_valid && s_valid && s_ready) begin
                m_valid <= 1'b1;
                m_data  <= s_data;
            end 
            // Case 2: Word consumption (Stage is full, sink is ready)
            else if (m_valid && m_ready) begin
                m_valid <= 1'b0;
            end
            // Case 3: Hold state (Stalled or waiting for input)
            else begin
                m_valid <= m_valid; // Hold current state (ensures m_valid stays high if stalled)
                // m_data holds its value if m_valid is 1 and m_ready is 0
            end
        end
    end
endmodule
