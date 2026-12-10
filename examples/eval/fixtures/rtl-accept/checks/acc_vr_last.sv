module public_repro;
    localparam int PKT = 4;
    localparam int L = 34;
    reg clk = 0, rst = 1, s_valid = 0, m_ready = 0;
    reg [7:0] s_data = 0;
    wire s_ready, m_valid, m_last;
    wire [7:0] m_data;
    acc_vr_last dut(.clk(clk), .rst(rst), .s_valid(s_valid), .s_ready(s_ready), .s_data(s_data),
        .m_valid(m_valid), .m_ready(m_ready), .m_data(m_data), .m_last(m_last));

    reg [0:L-1] svp = 34'b1111111101111111111011111111111111;
    reg [0:L-1] mrp = 34'b1010111100111110011001110101000011;
    integer i, errors, bm;
    reg expv;

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    initial begin
        errors = 0; bm = 0;
        tick();
        rst = 0;
        for (i = 0; i < L; i = i + 1) begin
            s_valid = svp[i]; m_ready = mrp[i]; s_data = i;
            #1;
            expv = (bm == PKT - 1);
            if (m_last !== expv) begin
                $display("cycle %0d: m_last expected %0d, got %0d (valid=%0d ready=%0d)", i + 1, expv, m_last, s_valid, m_ready);
                errors = errors + 1;
            end
            tick();
            if (s_valid && m_ready) bm = (bm == PKT - 1) ? 0 : bm + 1;
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
