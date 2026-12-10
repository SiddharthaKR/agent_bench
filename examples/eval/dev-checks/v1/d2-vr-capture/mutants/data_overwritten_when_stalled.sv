// Handshake correct, but m_data follows s_data whenever s_valid is high, so a stalled word changes.
module d2_vr_capture (
    input logic clk, input logic rst, input logic s_valid, output logic s_ready,
    input logic [7:0] s_data, output logic m_valid, input logic m_ready, output logic [7:0] m_data
);
    initial begin m_valid = 1'b0; m_data = 8'd0; end
    assign s_ready = !m_valid || m_ready;
    always_ff @(posedge clk) begin
        if (rst) begin
            m_valid <= 1'b0;
        end else if (s_valid && s_ready) begin
            m_valid <= 1'b1;
        end else if (m_ready) begin
            m_valid <= 1'b0;
        end
        if (s_valid) begin
            m_data <= s_data;
        end
    end
endmodule
