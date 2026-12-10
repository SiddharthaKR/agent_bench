// Unseen judge: packet lengths 1, 2, 4 and 5, independent random valid and ready, random resets.
module tb;
    logic clk = 0, rst = 1, s_valid = 0, m_ready = 0;
    logic [7:0] s_data = 0;
    wire [3:0] sr, mv, ml;
    wire [7:0] md1, md2, md4, md5;
    acc_vr_last #(.PKT(1)) d1(.clk(clk), .rst(rst), .s_valid(s_valid), .s_ready(sr[0]), .s_data(s_data), .m_valid(mv[0]), .m_ready(m_ready), .m_data(md1), .m_last(ml[0]));
    acc_vr_last #(.PKT(2)) d2(.clk(clk), .rst(rst), .s_valid(s_valid), .s_ready(sr[1]), .s_data(s_data), .m_valid(mv[1]), .m_ready(m_ready), .m_data(md2), .m_last(ml[1]));
    acc_vr_last #(.PKT(4)) d4(.clk(clk), .rst(rst), .s_valid(s_valid), .s_ready(sr[2]), .s_data(s_data), .m_valid(mv[2]), .m_ready(m_ready), .m_data(md4), .m_last(ml[2]));
    acc_vr_last #(.PKT(5)) d5(.clk(clk), .rst(rst), .s_valid(s_valid), .s_ready(sr[3]), .s_data(s_data), .m_valid(mv[3]), .m_ready(m_ready), .m_data(md5), .m_last(ml[3]));
    task tick; #2 clk = 1; #1; clk = 0; #1; endtask
    logic [31:0] lfsr = 32'h5eed1234;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, n, b1 = 0, b2 = 0, b4 = 0, b5 = 0;
    logic [3:0] expl;

    initial begin
        tick();
        rst = 0;
        for (n = 0; n < 8000; n++) begin
            step32();
            s_valid = (n < 4000) ? lfsr[6] : (lfsr[7:6] != 2'd0);
            m_ready = lfsr[9];
            s_data = lfsr[23:16];
            step32();
            rst = (lfsr[14:9] == 6'd0);
            #1;
            expl = {b5 == 4, b4 == 3, b2 == 1, b1 == 0};
            if (ml !== expl || mv !== {4{s_valid}} || sr !== {4{m_ready}} || md4 !== s_data) begin
                if (errors < 8) $display("FAIL cycle %0d: m_last expected %b, got %b", n + 1, expl, ml);
                errors++;
            end
            tick();
            if (rst) begin b1 = 0; b2 = 0; b4 = 0; b5 = 0; end
            else if (s_valid && m_ready) begin
                b1 = 0; b2 = (b2 == 1) ? 0 : b2 + 1; b4 = (b4 == 3) ? 0 : b4 + 1; b5 = (b5 == 4) ? 0 : b5 + 1;
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS acc-vr-last"); $finish;
    end
endmodule
