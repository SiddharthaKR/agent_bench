module public_repro;
    localparam int N = 3;
    localparam int L = 43;
    reg clk = 0, rst = 1, trig = 0;
    wire out;
    acc_edge_stretch dut(.clk(clk), .rst(rst), .trig(trig), .out(out));

    reg [0:L-1] pat = 43'b0100110000010000100001100000010000001100000;
    integer i, errors, rem;
    reg expv;

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    initial begin
        errors = 0; rem = 0;
        tick();
        rst = 0;
        for (i = 0; i < L; i = i + 1) begin
            trig = pat[i];
            tick();
            if (trig) rem = N; else if (rem > 0) rem = rem - 1;
            expv = (rem > 0);
            if (out !== expv) begin
                $display("cycle %0d: out expected %0d, got %0d (trig=%0d)", i + 1, expv, out, trig);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
