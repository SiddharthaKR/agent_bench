// Unseen judge: randomized backpressure and source gaps at several densities; order, loss, duplication, stall stability and full throughput.
module tb;
    logic clk = 0, rst = 1, s_valid = 0, m_ready = 0;
    logic [7:0] s_data = 0;
    logic s_ready, m_valid;
    logic [7:0] m_data;
    d2_vr_stage dut(clk, rst, s_valid, s_ready, s_data, m_valid, m_ready, m_data);

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    logic [31:0] lfsr;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int sent, got_n, errors = 0, n, cfg, vthresh, rthresh;
    logic held_valid;
    logic [7:0] held_data;
    int seeds [4];
    int vt [4];
    int rt [4];

    initial begin
        seeds[0] = 32'h1234567; seeds[1] = 32'h0badbeef; seeds[2] = 32'h2468ace1; seeds[3] = 32'h13579bdf;
        vt[0] = 12; vt[1] = 6; vt[2] = 15; vt[3] = 9;
        rt[0] = 4; rt[1] = 12; rt[2] = 8; rt[3] = 15;
        tick(); rst = 0;
        for (cfg = 0; cfg < 4; cfg++) begin
            lfsr = seeds[cfg]; vthresh = vt[cfg]; rthresh = rt[cfg];
            sent = 0; got_n = 0; held_valid = 0; held_data = 0;
            // Drain anything left from the previous configuration.
            s_valid = 0; m_ready = 1; tick(); tick(); tick(); sent = 0; got_n = 0;
            for (n = 0; n < 3000; n++) begin
                step32();
                s_valid = (lfsr[3:0] < vthresh);
                s_data = 8'h40 + sent[7:0];
                step32();
                m_ready = (lfsr[7:4] < rthresh);
                #1;
                if (held_valid && m_valid && m_data !== held_data) begin
                    if (errors < 8) $display("FAIL cfg %0d cycle %0d: payload changed under stall, expected %0d got %0d", cfg, n, held_data, m_data);
                    errors++;
                end
                if (m_valid && m_ready) begin
                    if (m_data !== 8'h40 + got_n[7:0]) begin
                        if (errors < 8) $display("FAIL cfg %0d cycle %0d: transfer %0d expected %0d got %0d", cfg, n, got_n, 8'h40 + got_n[7:0], m_data);
                        errors++;
                    end
                    got_n++;
                end
                held_valid = m_valid && !m_ready;
                held_data = m_data;
                if (s_valid && s_ready) sent++;
                tick();
            end
            if (got_n > sent || sent - got_n > 1) begin
                if (errors < 8) $display("FAIL cfg %0d: sent %0d received %0d", cfg, sent, got_n);
                errors++;
            end
        end
        // Full throughput: with a ready sink and a valid source, every cycle transfers one word.
        s_valid = 1; m_ready = 1; tick(); tick();
        for (n = 0; n < 20; n++) begin
            s_data = 8'hc0 + n[7:0];
            #1;
            if (s_ready !== 1'b1) begin
                if (errors < 8) $display("FAIL throughput cycle %0d: s_ready low with a ready sink", n);
                errors++;
            end
            tick();
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS d2-valid-ready"); $finish;
    end
endmodule
