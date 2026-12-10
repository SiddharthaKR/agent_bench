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
    // Internal state to hold the captured data
    logic [7:0] captured_data;
    logic data_valid_internal;

    // s_ready is high if the stage is empty (m_valid is low) or if the downstream is ready (m_ready is high).
    // Since it's a one-word stage, it's ready if it's not currently holding a word, or if it's holding one and the downstream is ready.
    assign s_ready = !data_valid_internal || m_ready;

    // Output data is the captured data when m_valid is high
    assign m_data = captured_data;

    always_ff @(posedge clk)
    begin
        if (rst)
        begin
            data_valid_internal <= 1'b0;
            captured_data <= 8'h00;
        end
        // Capture logic: A word is accepted when s_valid and s_ready are both high.
        else if (s_valid && s_ready)
        begin
            // Capture the data
            captured_data <= s_data;
            // Mark that data is now present
            data_valid_internal <= 1'b1;
        end
        // Dequeue logic: Data is presented when m_valid is high, until m_ready is high.
        // If m_ready is high, the stage is empty again.
        else if (m_ready && data_valid_internal)
        begin
            // Dequeue the word
            data_valid_internal <= 1'b0;
            // captured_data is implicitly cleared/overwritten on next capture, but setting it to 0 is safer
            captured_data <= 8'h00;
        end
    end
endmodule