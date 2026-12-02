module dev_axis_ready_comb (
    input  logic        clk,
    input  logic        rst,
    input  logic        s_axis_tvalid,
    output logic        s_axis_tready,
    input  logic [7:0]  s_axis_tdata,
    output logic        m_axis_tvalid,
    input  logic        m_axis_tready,
    output logic [15:0] m_axis_tdata
);
    logic       has_low;
    logic [7:0] low_byte;

    assign s_axis_tready = s_axis_tvalid && (!m_axis_tvalid || m_axis_tready);

    always_ff @(posedge clk) begin
        if (rst) begin
            m_axis_tvalid <= 1'b0;
            m_axis_tdata  <= 16'd0;
            has_low       <= 1'b0;
            low_byte      <= 8'd0;
        end else begin
            if (m_axis_tvalid && m_axis_tready)
                m_axis_tvalid <= 1'b0;
            if (s_axis_tvalid && s_axis_tready) begin
                if (!has_low) begin
                    low_byte <= s_axis_tdata;
                    has_low  <= 1'b1;
                end else begin
                    m_axis_tdata  <= {s_axis_tdata, low_byte};
                    m_axis_tvalid <= 1'b1;
                    has_low       <= 1'b0;
                end
            end
        end
    end
endmodule
