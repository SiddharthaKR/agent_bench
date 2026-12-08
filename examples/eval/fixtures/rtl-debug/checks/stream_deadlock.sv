module public_repro;
    reg clk = 0, rst = 1, s_valid = 0, m_ready = 0;
    reg [7:0] s_data = 0;
    wire s_ready, m_valid;
    wire [7:0] m_data;
    stream_deadlock dut(clk, rst, s_valid, s_ready, s_data, m_valid, m_ready, m_data);

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        tick();
        rst = 0; s_valid = 1; s_data = 8'h53;
        #1;
        if (s_ready !== 1) $fatal(1, "The empty stage must accept data under downstream backpressure");
        tick();
        s_data = 8'ha1;
        tick();
        if (s_ready !== 0 || m_valid !== 1 || m_data !== 8'h53) $fatal(1, "Stalled payload changed");
        m_ready = 1;
        tick();
        if (m_valid !== 1 || m_data !== 8'ha1) $fatal(1, "Failed to replace a transferred word");
        $display("PASS"); $finish;
    end
endmodule
