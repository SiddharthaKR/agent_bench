`timescale 1ns/1ps
module capture_tb;
    parameter integer DEPTH = 8;
    parameter integer SEED = 11;
    reg clk = 0;
    always #5 clk = ~clk;
    reg rst = 1, s_valid = 0, m_ready = 0;
    reg [15:0] s_data = 0;
    wire s_ready, m_valid;
    wire [15:0] m_data;
    stream_capture #(.DEPTH(DEPTH)) dut (.*);

    integer writes = 0, reads = 0, bursts = 0, stalls = 0;
    reg [15:0] expected [0:DEPTH-1];
    reg [15:0] stalled_data;
    reg held = 0;
    always @(posedge clk) begin
        if (rst) begin
            writes = 0;
            reads = 0;
            held = 0;
        end else begin
            if (held && (m_valid !== 1'b1 || m_data !== stalled_data))
                $fatal(1, "Output changed after a stalled transfer");
            if (m_valid && writes != DEPTH)
                $fatal(1, "Output became valid before the burst was full");
            if (writes == DEPTH && s_ready !== 1'b0)
                $fatal(1, "Input ready during replay");
            held = m_valid && !m_ready;
            if (held) begin
                stalled_data = m_data;
                stalls = stalls + 1;
            end
            if (m_valid && m_ready) begin
                if (m_data !== expected[reads])
                    $fatal(1, "Payload index %0d expected %h found %h", reads, expected[reads], m_data);
                reads = reads + 1;
                if (reads == DEPTH) begin
                    bursts = bursts + 1;
                    writes = 0;
                    reads = 0;
                end
            end
            if (s_valid && s_ready) begin
                expected[writes] = s_data;
                writes = writes + 1;
            end
        end
    end

    task tick(input reg valid, input reg ready, input reg [15:0] data);
        @(negedge clk);
        s_valid = valid;
        m_ready = ready;
        s_data = data;
        @(posedge clk);
        #1;
    endtask

    task reset_dut;
        @(negedge clk);
        rst = 1;
        s_valid = 0;
        m_ready = 1;
        repeat (2) @(negedge clk);
        if (m_valid !== 1'b0) $fatal(1, "Reset left replay valid");
        rst = 0;
    endtask

    task fill(input integer words, input integer salt);
        integer cycles;
        cycles = 0;
        while (writes < words && cycles < 4 * DEPTH + 10) begin
            tick(cycles % 5 != 2, 0, SEED * 1439 + salt * 79 + cycles * 1507);
            cycles = cycles + 1;
        end
        if (writes != words) $fatal(1, "Capture stalled after %0d words", writes);
    endtask

    task drain(input integer target);
        integer cycles;
        cycles = 0;
        repeat (8) tick(1, 0, 16'hDEAD);
        while (bursts < target && cycles < 5 * DEPTH + 20) begin
            tick(1, (cycles + SEED) % 7 > 2, 16'hBADD);
            cycles = cycles + 1;
        end
        if (bursts != target) $fatal(1, "Replay timed out at word %0d", reads);
    endtask

    initial begin
        reset_dut();
        fill(DEPTH / 2, 1);
        reset_dut();
        fill(DEPTH, 2);
        repeat (12) tick(0, 0, 0);
        if (!m_valid) $fatal(1, "Full burst never presented its first word");
        reset_dut();
        fill(DEPTH, 3);
        drain(1);
        fill(DEPTH, 4);
        drain(2);
        if (stalls < 4) $fatal(1, "Insufficient stalled-output coverage");
        $display("CAPTURE_PASS depth=%0d seed=%0d bursts=%0d stalls=%0d", DEPTH, SEED, bursts, stalls);
        $finish;
    end
endmodule
