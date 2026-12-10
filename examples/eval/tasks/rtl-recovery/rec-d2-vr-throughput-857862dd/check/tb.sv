// Unseen judge: randomized source gaps, backpressure and payloads at several densities, random resets; every cycle is compared with a
// model of a one-word stage that is ready whenever it is empty or the sink is ready.
module tb;
    logic clk = 0, rst = 1, s_valid = 0, m_ready = 0;
    logic [7:0] s_data = 0;
    logic s_ready, m_valid;
    logic [7:0] m_data;
    d2_vr_throughput dut(clk, rst, s_valid, s_ready, s_data, m_valid, m_ready, m_data);

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    logic [31:0] lfsr;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, n, cfg;
    logic occ;
    logic [7:0] md;
    logic rdy;
    int seeds [4];
    int vt [4];
    int rt [4];

    initial begin
        seeds[0] = 32'h1234567; seeds[1] = 32'h1f2e3d4c; seeds[2] = 32'h5a5a1234; seeds[3] = 32'h0f0f7777;
        vt[0] = 16; vt[1] = 12; vt[2] = 6; vt[3] = 14;
        rt[0] = 16; rt[1] = 5; rt[2] = 13; rt[3] = 9;
        tick(); rst = 0;
        for (cfg = 0; cfg < 4; cfg++) begin
            lfsr = seeds[cfg];
            occ = 0; md = 0;
            rst = 1; s_valid = 0; m_ready = 0; tick(); rst = 0;
            for (n = 0; n < 3000; n++) begin
                step32();
                s_valid = (lfsr[3:0] < vt[cfg]);
                s_data = lfsr[15:8];
                step32();
                m_ready = (lfsr[7:4] < rt[cfg]);
                rst = (lfsr[19:14] == 6'd0);
                #1;
                rdy = !occ || m_ready;
                if (s_ready !== rdy) begin
                    if (errors < 8) $display("FAIL cfg %0d cycle %0d: s_ready expected %0d, got %0d", cfg, n, rdy, s_ready);
                    errors++;
                end
                if (m_valid !== occ) begin
                    if (errors < 8) $display("FAIL cfg %0d cycle %0d: m_valid expected %0d, got %0d", cfg, n, occ, m_valid);
                    errors++;
                end else if (occ && m_data !== md) begin
                    if (errors < 8) $display("FAIL cfg %0d cycle %0d: m_data expected %0d, got %0d", cfg, n, md, m_data);
                    errors++;
                end
                if (rst) occ = 0;
                else if (s_valid && rdy) begin occ = 1; md = s_data; end
                else if (m_ready) occ = 0;
                tick();
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS d2-vr-throughput"); $finish;
    end
endmodule
