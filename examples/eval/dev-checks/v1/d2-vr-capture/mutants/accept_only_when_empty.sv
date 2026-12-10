// m_data capture fixed, but a word offered on the departure edge of a full stage is dropped.
module d2_vr_capture (
    input logic clk, input logic rst, input logic s_valid, output logic s_ready,
    input logic [7:0] s_data, output logic m_valid, input logic m_ready, output logic [7:0] m_data
);
    initial begin m_valid = 1'b0; m_data = 8'd0; end
    assign s_ready = !m_valid || m_ready;
    always_ff @(posedge clk) begin
        if (rst) begin
            m_valid <= 1'b0; m_data <= 8'd0;
        end else begin
            if (s_valid && s_ready && !m_valid) begin
                m_valid <= 1'b1; m_data <= s_data;
            end else if (m_ready && m_valid) begin
                m_valid <= 1'b0;
            end
        end
    end
endmodule
