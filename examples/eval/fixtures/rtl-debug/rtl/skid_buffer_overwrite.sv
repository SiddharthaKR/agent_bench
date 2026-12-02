module skid_buffer_overwrite (
    input  logic       clk,
    input  logic       rst,
    input  logic       s_valid,
    output logic       s_ready,
    input  logic [7:0] s_data,
    output logic       m_valid,
    input  logic       m_ready,
    output logic [7:0] m_data
);
    logic       skid_valid;
    logic [7:0] skid_data;

    assign s_ready = !skid_valid;

    always_ff @(posedge clk) begin
        if (rst) begin
            m_valid    <= 1'b0;
            m_data     <= 8'd0;
            skid_valid <= 1'b0;
            skid_data  <= 8'd0;
        end else begin
            if (m_valid && m_ready) begin
                if (skid_valid) begin
                    m_valid    <= 1'b1;
                    m_data     <= skid_data;
                    skid_valid <= 1'b0;
                end else if (s_valid && s_ready) begin
                    m_valid <= 1'b1;
                    m_data  <= s_data;
                end else begin
                    m_valid <= 1'b0;
                end
            end else if (s_valid && s_ready) begin
                m_valid <= 1'b1;
                m_data  <= s_data;
            end
        end
    end
endmodule
