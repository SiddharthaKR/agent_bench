// dev-checks v1: derived only from the public task text and the port list.
module public_repro;
    reg clk = 0, rst = 1, s_valid = 0, m_ready = 0;
    reg [7:0] s_data = 0;
    wire s_ready, m_valid;
    wire [7:0] m_data;
    d2_vr_capture dut(clk, rst, s_valid, s_ready, s_data, m_valid, m_ready, m_data);

    integer cyc, errors, i, j;
    reg occ, rdy;
    reg [7:0] md, nextdata;
    reg [31:0] seed;

    function [31:0] nxt(input [31:0] s);
        reg [31:0] x;
        begin x = s; x = x ^ (x << 13); x = x ^ (x >> 17); x = x ^ (x << 5); nxt = x; end
    endfunction

    // One clock edge. Inputs are applied, the pre-edge combinational and registered view is
    // checked against a one-word model, then the edge is taken.
    task step(input r, input sv, input mr);
        begin
            rst = r; s_valid = sv; m_ready = mr; s_data = nextdata;
            #1;
            cyc = cyc + 1;
            rdy = !occ || mr;
            if (rdy && s_ready !== 1'b1) begin
                if (errors < 12) $display("cycle %0d: s_ready expected 1, got %0d (stage %0s, m_ready=%0d)", cyc, s_ready, occ ? "full" : "empty", mr);
                errors = errors + 1;
            end
            if (!rdy && sv && s_ready !== 1'b0) begin
                if (errors < 12) $display("cycle %0d: s_ready expected 0, got %0d (stage full, m_ready=0, s_valid=1: a word would be lost)", cyc, s_ready);
                errors = errors + 1;
            end
            if (m_valid !== occ) begin
                if (errors < 12) $display("cycle %0d: m_valid expected %0d, got %0d (s_valid=%0d, m_ready=%0d)", cyc, occ, m_valid, sv, mr);
                errors = errors + 1;
            end else if (occ && m_data !== md) begin
                if (errors < 12) $display("cycle %0d: m_data expected %0d, got %0d (m_ready=%0d, s_valid=%0d, s_data=%0d)", cyc, md, m_data, mr, sv, s_data);
                errors = errors + 1;
            end
            // model edge
            if (r) occ = 0;
            else begin
                if (sv && rdy) begin occ = 1; md = s_data; nextdata = nextdata + 8'd7; end
                else if (mr) occ = 0;
            end
            #1 clk = 1; #1 clk = 0; #1;
        end
    endtask

    initial begin
        errors = 0; cyc = 0; occ = 0; md = 0; nextdata = 8'h41; seed = 32'hc0ffee11;
        // Unchecked first reset edge: designs without initial values are only defined after it.
        #2 clk = 1; #1 clk = 0; #1;
        step(1,0,0);
        // Fill, then stall with the source offering new data: stored word must hold.
        step(0,1,0); for (i = 0; i < 4; i = i + 1) step(0,1,0); for (i = 0; i < 3; i = i + 1) step(0,0,0);
        // Drain, then a slow sink.
        step(0,0,1); step(0,0,1);
        // Full throughput: valid and ready both held high, one word per cycle.
        for (i = 0; i < 12; i = i + 1) step(0,1,1);
        // Replacement on the departure edge, then source gap while sink ready.
        step(0,0,1); step(0,0,1);
        // Stall with s_valid pulsing and data changing.
        step(0,1,0); step(0,0,0); step(0,1,0); step(0,1,1); step(0,1,0); step(0,1,1); step(0,0,1);
        // m_ready high while empty must not invent a word.
        step(0,0,1); step(0,0,1); step(0,1,1); step(0,0,1);
        // Reset while full, with and without a word offered, then normal flow.
        step(0,1,0); step(1,0,0); step(0,0,1); step(0,1,0); step(1,1,0); step(0,1,1); step(0,0,1);
        step(0,1,0); step(1,1,1); step(0,1,1); step(0,1,1); step(0,0,1);
        // Random traffic at several densities: (valid prob, ready prob) in 1/8ths.
        for (j = 0; j < 4; j = j + 1) begin
            for (i = 0; i < 150; i = i + 1) begin
                seed = nxt(seed);
                case (j)
                    0: step(seed[11:8] == 0, seed[2:0] != 0, seed[5:3] != 0);
                    1: step(seed[11:8] == 0, seed[2:0] != 0, seed[5:3] < 2);
                    2: step(seed[11:8] == 0, seed[2:0] < 2,  seed[5:3] != 0);
                    default: step(seed[11:8] == 0, seed[0], seed[1]);
                endcase
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
