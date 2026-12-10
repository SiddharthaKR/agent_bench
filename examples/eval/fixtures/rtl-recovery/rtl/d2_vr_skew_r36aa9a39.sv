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

    // s_ready is high if the stage is empty (m_valid is low) or m_ready is high.
    // The stage is empty when m_valid is low.
    assign s_ready = !m_valid || m_ready;

    always_ff @(posedge clk)
    begin
        if (rst)
        begin
            m_valid <= 1'b0;
            m_data  <= 8'b0;
            d_q     <= 8'b0;
        end
        else
        begin
            // Data capture: d_q should capture s_data when a word is accepted.
            // A word is accepted when s_valid && s_ready.
            if (s_valid && s_ready)
            begin
                d_q <= s_data;
                m_valid <= 1'b1;
            end
            // Data transfer: m_data should hold the value captured in d_q when m_valid is high
            // and m_ready is high, or when m_valid is high and m_ready is low (to hold the value).
            else if (m_valid && m_ready)
            begin
                m_valid <= 1'b0;
                // The data presented on m_data should be the one captured when m_valid went high.
                // Since d_q captures s_data on the accepting edge, we use d_q here.
                m_data <= d_q;
            end
            // Hold state: If m_valid is high but m_ready is low, m_data must hold the value.
            // If m_valid is low, m_data should be 0 (or whatever the initial state is, but we ensure it holds).
            else if (m_valid && !m_ready)
            begin
                // Hold the current value in m_data
                // m_data <= m_data; // Implicitly handled by not assigning, but explicit is clearer if needed
            end
            // Reset state: If m_valid is low and m_ready is low, m_data should be 0.
            else if (!m_valid && !m_ready)
            begin
                m_data <= 8'b0;
            end
        end
    end

    // Output assignment for m_data: it must hold the value when m_valid is high.
    // The value is set when m_valid transitions to 1 (i.e., when s_valid && s_ready occurs).
    // We use d_q which captures s_data on the accepting edge.
    // The logic above handles the state transitions for m_valid and m_data.
    // We need to ensure m_data reflects d_q when m_valid is high.
    // Since m_data is registered in the always_ff block, we rely on that.

    // Re-evaluating the requirement: "m_data must stay unchanged until m_valid and m_ready are both high on an edge."
    // This means m_data should hold the value captured when m_valid became 1.
    // Let's simplify the state machine based on the required behavior.

    logic [7:0] captured_data;

    always_ff @(posedge clk)
    begin
        if (rst)
        begin
            m_valid <= 1'b0;
            m_data  <= 8'b0;
            captured_data <= 8'b0;
        end
        else
        begin
            // 1. Capture data when accepted
            if (s_valid && s_ready)
            begin
                captured_data <= s_data;
                m_valid <= 1'b1;
            end
            // 2. Deassert m_valid when consumed
            else if (m_valid && m_ready)
            begin
                m_valid <= 1'b0;
            end
            // 3. Hold state
            else if (m_valid && !m_ready)
            begin
                // m_valid remains 1, m_data holds captured_data
            end
            else if (!m_valid && !m_ready)
            begin
                // Idle state, m_data is 0
                m_data <= 8'b0;
            end
            // 4. Update m_data when m_valid is high
            // m_data must hold captured_data when m_valid is high.
            // If m_valid is high, m_data should be captured_data.
            // If m_valid is low, m_data should be 0 (or whatever the initial state is).
            if (m_valid) begin
                m_data <= captured_data;
            end
        end
    end
endmodule