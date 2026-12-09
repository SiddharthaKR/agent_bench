module public_repro;
    localparam int N = 40;
    reg clk = 0, rst = 1, s_valid = 0, m_ready = 0;
    reg [7:0] s_data = 0;
    wire s_ready, m_valid;
    wire [7:0] m_data;
    d2_vr_stage dut(clk, rst, s_valid, s_ready, s_data, m_valid, m_ready, m_data);

    // Fixed backpressure pattern; the source holds each word until it is accepted.
    reg [0:N-1] rdy = 40'b1001011000100110010001101100010011001010;
    integer i, errors, sent, got_n;
    reg held_valid;
    reg [7:0] held_data;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        errors = 0; sent = 0; got_n = 0; held_valid = 0; held_data = 0;
        tick();
        rst = 0;
        for (i = 0; i < N; i = i + 1) begin
            s_valid = (i % 5) != 3 || sent > got_n;
            s_data = 8'h10 + sent;
            m_ready = rdy[i];
            #1;
            if (held_valid && m_valid && m_data !== held_data) begin
                $display("cycle %0d: m_data expected %0d, got %0d (payload must hold while stalled)", i, held_data, m_data);
                errors = errors + 1;
            end
            if (m_valid && m_ready) begin
                if (m_data !== 8'h10 + got_n) begin
                    $display("cycle %0d: m_data expected %0d, got %0d (transfer %0d)", i, 8'h10 + got_n, m_data, got_n);
                    errors = errors + 1;
                end
                got_n = got_n + 1;
            end
            held_valid = m_valid && !m_ready;
            held_data = m_data;
            if (s_valid && s_ready) sent = sent + 1;
            tick();
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
