`timescale 1ns/1ps
module scu35_capture_judge;
    localparam integer DEPTH = 1024;
    reg clk = 0;
    always #5 clk = ~clk;
    reg rst = 1, s_valid = 0, m_ready = 0;
    reg [15:0] s_data = 0;
    wire s_ready, m_valid;
    wire [15:0] m_data;
    stream_capture #(.DEPTH(DEPTH)) dut (.*);

    function automatic [15:0] payload(input integer epoch, input integer offset);
        payload = (16'hFEED ^ (epoch * 16'h10F7)) + (offset * 16'h972B) + (offset >> 2);
    endfunction

    task reset_while_active;
        @(negedge clk);
        rst = 1;
        s_valid = 1;
        s_data = 16'h593D;
        m_ready = 1;
        @(negedge clk);
        if (m_valid !== 1'b0) $fatal(1, "Reset did not cancel output valid");
        rst = 0;
        s_valid = 0;
        m_ready = 0;
    endtask

    task capture(input integer epoch);
        integer sent, cycles;
        sent = 0;
        cycles = 0;
        while (sent < DEPTH && cycles < 4 * DEPTH) begin
            @(negedge clk);
            m_ready = 1;
            s_valid = cycles % 11 != 4 && cycles % 13 != 3;
            s_data = payload(epoch, sent);
            @(posedge clk);
            if (m_valid !== 1'b0) $fatal(1, "Output valid with only %0d words", sent);
            if (s_valid && s_ready) sent = sent + 1;
            cycles = cycles + 1;
        end
        if (sent != DEPTH) $fatal(1, "Only %0d words accepted", sent);
    endtask

    task replay(input integer epoch, input integer limit);
        integer seen, cycles;
        reg held;
        reg [15:0] held_word;
        seen = 0;
        cycles = 0;
        held = 0;
        while (seen < limit && cycles < 6 * DEPTH) begin
            @(negedge clk);
            s_valid = 1;
            s_data = 16'h8A75;
            m_ready = cycles > 31 && (cycles % 9 < 4);
            @(posedge clk);
            if (s_ready !== 1'b0) $fatal(1, "Input ready during replay at cycle %0d", cycles);
            if (held && (m_valid !== 1'b1 || m_data !== held_word))
                $fatal(1, "Output not held across backpressure");
            if (m_valid && m_ready) begin
                if (m_data !== payload(epoch, seen))
                    $fatal(1, "Epoch %0d word %0d expected %h found %h", epoch, seen, payload(epoch, seen), m_data);
                seen = seen + 1;
            end
            held = m_valid && !m_ready;
            held_word = m_data;
            cycles = cycles + 1;
        end
        if (seen != limit) $fatal(1, "Replay stopped at word %0d of %0d", seen, limit);
        @(negedge clk);
        s_valid = 0;
        m_ready = 0;
    endtask

    initial begin
        reset_while_active();
        capture(7);
        replay(7, DEPTH - 3);
        reset_while_active();
        capture(13);
        replay(13, DEPTH);
        capture(25);
        replay(25, DEPTH);
        repeat (14) begin
            @(posedge clk);
            if (m_valid !== 1'b0) $fatal(1, "Unexpected extra output word");
        end
        $display("INDEPENDENT_CAPTURE_JUDGE_PASS depth=%0d words=%0d", DEPTH, 3 * DEPTH - 3);
        $finish;
    end
endmodule

module IBUFDS(input wire I, IB, output wire O);
    assign O = I;
endmodule

module scu35_board_judge;
    localparam integer TICK = 7;
    localparam integer DEPTH = 4;
    reg clk = 0;
    always #5 clk = ~clk;
    reg [2:0] sw = 3'b001;
    wire [3:0] led;
    scu35_counter #(.CAPTURE_DEPTH(DEPTH), .TICK_CYCLES(TICK)) dut (
        .clk_p(clk), .clk_n(~clk), .sw(sw), .led(led)
    );

    integer cycle = 0, last_change = -TICK, count = 0;
    always @(negedge clk) begin
        cycle = cycle + 1;
        if (sw[0]) begin
            count = 0;
            last_change = cycle - TICK;
        end else if (led !== count[3:0]) begin
            if (led !== count[3:0] + 4'd1 || cycle - last_change < TICK)
                $fatal(1, "LED replay count changed outside a valid tick: %h at cycle %0d", led, cycle);
            count = count + 1;
            last_change = cycle;
        end
    end

    task wait_cycles(input integer cycles);
        repeat (cycles) @(posedge clk);
        #1;
    endtask

    initial begin
        wait_cycles(9);
        sw = 3'b010;
        wait_cycles(20);
        if (led !== 0) $fatal(1, "Capture alone advanced the replay count");
        sw = 3'b100;
        while (led === 0 && cycle < 60) wait_cycles(1);
        if (led !== 1) $fatal(1, "No first replay word");
        sw = 3'b000;
        wait_cycles(3 * TICK);
        if (led !== 1) $fatal(1, "Replay advanced while disabled");
        sw = 3'b100;
        wait_cycles((DEPTH + 2) * TICK);
        if (led !== DEPTH) $fatal(1, "Expected a full %0d-word replay, observed %0d", DEPTH, led);
        sw = 3'b001;
        wait_cycles(8);
        if (led !== 0) $fatal(1, "Reset failed after replay");
        $display("INDEPENDENT_BOARD_JUDGE_PASS depth=%0d tick=%0d", DEPTH, TICK);
        $finish;
    end
endmodule
