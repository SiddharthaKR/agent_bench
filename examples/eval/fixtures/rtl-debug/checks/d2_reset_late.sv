module public_repro;
    localparam int N = 24;
    reg clk = 0, rst = 1, en = 0;
    reg [7:0] din = 0;
    wire [7:0] acc;
    d2_reset_late dut(clk, rst, en, din, acc);

    // Each reset is followed by a cycle in which no sample is added.
    reg [0:N-1] rsts = 24'b000001000000100000010000;
    reg [0:N-1] ens  = 24'b011111011111001111110111;
    integer i, errors;
    reg [7:0] am;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        errors = 0; am = 0;
        tick();
        rst = 0;
        for (i = 0; i < N; i = i + 1) begin
            rst = rsts[i]; en = ens[i]; din = 8'd7 + 3 * i;
            tick();
            if (rst) am = 0;
            else if (en) am = am + din;
            if (acc !== am) begin
                $display("cycle %0d: acc expected %0d, got %0d (rst=%0d, en=%0d, din=%0d)", i + 1, am, acc, rst, en, din);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
