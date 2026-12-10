module public_repro;
    localparam int N = 24;
    reg clk = 0, rst = 1, s_valid = 0, m_ready = 0;
    reg [7:0] s_data = 0;
    wire s_ready, m_valid;
    wire [7:0] m_data;
    d2_vr_throughput dut(clk, rst, s_valid, s_ready, s_data, m_valid, m_ready, m_data);

    reg [0:N-1] svs = 24'b111111111111010001001000;
    reg [0:N-1] mrs = 24'b111111111111100010010011;
    integer i, errors;
    reg occ, rdy;
    reg [7:0] md;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        errors = 0; occ = 0; md = 0;
        tick();
        rst = 0;
        for (i = 0; i < N; i = i + 1) begin
            s_valid = svs[i]; m_ready = mrs[i]; s_data = 8'h30 + i;
            #1;
            rdy = !occ || m_ready;
            if (rdy && s_ready !== 1'b1) begin
                $display("cycle %0d: s_ready expected 1, got %0d (stage %0s, m_ready=%0d)", i + 1, s_ready, occ ? "full" : "empty", m_ready);
                errors = errors + 1;
            end
            if (m_valid !== occ) begin
                $display("cycle %0d: m_valid expected %0d, got %0d", i + 1, occ, m_valid);
                errors = errors + 1;
            end else if (occ && m_data !== md) begin
                $display("cycle %0d: m_data expected %0d, got %0d", i + 1, md, m_data);
                errors = errors + 1;
            end
            if (s_valid && rdy) begin occ = 1; md = s_data; end
            else if (m_ready) occ = 0;
            tick();
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
