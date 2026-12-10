module public_repro;
    localparam int N = 41;
    reg clk = 0, rst = 1, bit_in = 0;
    wire hit;
    d2_fsm_seq dut(clk, rst, bit_in, hit);

    reg [0:N-1] bits = 41'b10101100_101100_101011_011000_10101100_101011_0;
    reg [3:0] hist;
    integer i, errors;
    reg ehit;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        errors = 0; hist = 4'b0000;
        tick();
        rst = 0;
        for (i = 0; i < N; i = i + 1) begin
            bit_in = bits[i];
            tick();
            hist = {hist[2:0], bit_in};
            ehit = (hist == 4'b1011);
            if (hit !== ehit) begin
                $display("cycle %0d: hit expected %0d, got %0d (bit_in=%0d, last four bits=%b)", i + 1, ehit, hit, bit_in, hist);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
