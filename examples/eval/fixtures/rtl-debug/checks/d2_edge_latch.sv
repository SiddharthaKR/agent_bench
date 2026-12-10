module public_repro;
    localparam int N = 20;
    reg clk = 0, rst = 1, ev = 0, ack = 0;
    wire seen;
    d2_edge_latch dut(clk, rst, ev, ack, seen);

    reg [0:N-1] evs  = 20'b01001000110010000000;
    reg [0:N-1] acks = 20'b00011001101010100000;
    integer i, errors;
    reg m;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        errors = 0; m = 0;
        tick();
        rst = 0;
        for (i = 0; i < N; i = i + 1) begin
            ev = evs[i]; ack = acks[i];
            tick();
            if (ev) m = 1;
            else if (ack) m = 0;
            if (seen !== m) begin
                $display("cycle %0d: seen expected %0d, got %0d (ev=%0d, ack=%0d)", i + 1, m, seen, ev, ack);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
