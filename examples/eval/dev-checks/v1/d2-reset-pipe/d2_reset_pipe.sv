// dev-checks v1: derived only from the public task text and the port list.
// A word presented on edge k is visible on out_valid/out_data after edge k+2; rst discards all words in flight.
module public_repro;
    reg clk = 0, rst = 1, in_valid = 0;
    reg [7:0] in_data = 0;
    wire out_valid;
    wire [7:0] out_data;
    d2_reset_pipe dut(clk, rst, in_valid, in_data, out_valid, out_data);

    integer cyc, errors, i;
    reg v1, v2, ov;
    reg [7:0] d1, d2, od, nextdata;
    reg [31:0] seed;

    function [31:0] nxt(input [31:0] s);
        reg [31:0] x;
        begin x = s; x = x ^ (x << 13); x = x ^ (x >> 17); x = x ^ (x << 5); nxt = x; end
    endfunction

    task step(input r, input v);
        begin
            rst = r; in_valid = v; in_data = nextdata; nextdata = nextdata + 8'd5;
            #2 clk = 1; #1; clk = 0; #1;
            cyc = cyc + 1;
            if (r) begin v1 = 0; v2 = 0; ov = 0; end
            else begin
                ov = v2; od = d2; v2 = v1; d2 = d1; v1 = v; d1 = in_data;
            end
            if (out_valid !== ov) begin
                if (errors < 12) $display("cycle %0d: out_valid expected %0d, got %0d (rst=%0d, in_valid=%0d)", cyc, ov, out_valid, r, v);
                errors = errors + 1;
            end else if (ov && out_data !== od) begin
                if (errors < 12) $display("cycle %0d: out_data expected %0d, got %0d (rst=%0d, in_valid=%0d)", cyc, od, out_data, r, v);
                errors = errors + 1;
            end
        end
    endtask

    initial begin
        errors = 0; cyc = 0; nextdata = 8'h11; seed = 32'hfeed5eed;
        v1 = 0; v2 = 0; ov = 0; od = 0; d1 = 0; d2 = 0;
        step(1,0);
        // Latency and streaming.
        for (i = 0; i < 6; i = i + 1) step(0,1);
        for (i = 0; i < 4; i = i + 1) step(0,0);
        // Reset at each age of an in-flight word (0, 1, 2 and 3 edges after entry).
        step(0,1); step(1,0); step(0,0); step(0,0); step(0,0); step(0,0);
        step(0,1); step(0,0); step(1,0); step(0,0); step(0,0); step(0,0); step(0,0);
        step(0,1); step(0,0); step(0,0); step(1,0); step(0,0); step(0,0); step(0,0); step(0,0);
        step(0,1); step(0,0); step(0,0); step(0,0); step(1,0); step(0,0); step(0,0); step(0,0);
        // Reset with a full pipeline and with a word offered on the reset edge.
        step(0,1); step(0,1); step(0,1); step(1,1); step(0,0); step(0,0); step(0,0); step(0,0);
        step(0,1); step(0,1); step(0,1); step(0,1); step(1,0); step(0,1); step(0,1); step(0,0); step(0,0); step(0,0);
        // Words entering right after the reset flow through; held and repeated resets.
        step(0,1); step(0,1); step(1,1); step(1,1); step(0,1); step(0,0); step(0,0); step(0,0);
        step(0,1); step(0,1); step(1,0); step(0,0); step(1,0); step(0,1); step(0,1); step(0,0); step(0,0); step(0,0);
        // Random traffic with resets.
        for (i = 0; i < 1000; i = i + 1) begin
            seed = nxt(seed);
            step(seed[3:0] == 0, seed[6:4] < 5);
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
