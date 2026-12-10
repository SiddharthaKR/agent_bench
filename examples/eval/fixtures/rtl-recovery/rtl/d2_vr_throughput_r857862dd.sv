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
    // Internal state to track if the stage is full
    logic stage_full;

    // Initial values
    initial begin
        m_valid = 1'b0;
        m_data  = 8'd0;
        stage_full = 1'b0;
    end

    // s_ready must be high if the stage is empty (stage_full == 0)
    // OR if the sink is ready (m_ready == 1) and the stage is full (to allow draining)
    // The requirement is: s_ready must be high whenever the stage is empty OR m_ready is high.
    // If stage_full is 0 (empty), s_ready must be 1.
    // If stage_full is 1 (full), s_ready must be 1 if m_ready is 1.
    // This simplifies to: s_ready = !stage_full || m_ready;
    assign s_ready = !stage_full || m_ready;

    always_ff @(posedge clk)
    begin
        if (rst)
        begin
            m_valid <= 1'b0;
            stage_full <= 1'b0;
        end
        else
        begin
            // 1. Handle input acceptance (Stage fills up)
            if (s_valid && s_ready)
            begin
                // Stage accepts data
                m_valid <= 1'b1;
                m_data  <= s_data;
                stage_full <= 1'b1; // Stage is now full
            end

            // 2. Handle output transmission (Stage drains)
            if (m_ready && m_valid)
            begin
                // Data is accepted by the sink, stage drains
                m_valid <= 1'b0;
                stage_full <= 1'b0; // Stage is now empty
            end
        end
    end
endmodule