module public_repro;
    localparam int H = 3;
    localparam int L = 48;
    reg clk = 0, rst = 1, evt = 0;
    wire pulse;
    acc_edge_holdoff dut(.clk(clk), .rst(rst), .evt(evt), .pulse(pulse));

    reg [0:L-1] pat = 48'b100100000100100000100100000100010000010001000000;
    integer i, errors, hold;
    reg expv;

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    initial begin
        errors = 0; hold = 0;
        tick();
        rst = 0;
        for (i = 0; i < L; i = i + 1) begin
            evt = pat[i];
            tick();
            expv = 0;
            if (hold > 0) hold = hold - 1;
            else if (evt) begin expv = 1; hold = H; end
            if (pulse !== expv) begin
                $display("cycle %0d: pulse expected %0d, got %0d (evt=%0d)", i + 1, expv, pulse, evt);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
