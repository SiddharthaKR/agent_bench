module public_repro;
    localparam int HOLD = 3;
    localparam int L = 19;
    reg clk = 0, rst_in = 1;
    wire rst_out;
    acc_reset_release dut(.clk(clk), .rst_in(rst_in), .rst_out(rst_out));

    reg [0:L-1] pat = 19'b1001010010010000000;
    integer i, errors, k;
    reg expv;

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    initial begin
        errors = 0; k = 0;
        tick();
        for (i = 0; i < L; i = i + 1) begin
            rst_in = pat[i];
            tick();
            if (rst_in) k = 0; else k = k + 1;
            expv = (k < HOLD);
            if (rst_out !== expv) begin
                $display("cycle %0d: rst_out expected %0d, got %0d (rst_in=%0d)", i + 1, expv, rst_out, rst_in);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
