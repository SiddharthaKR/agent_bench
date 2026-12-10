module public_repro;
    localparam int N = 24;
    reg clk = 0, rst = 1, in_valid = 0;
    reg [7:0] in_data = 0;
    wire out_valid;
    wire [7:0] out_data;
    d2_reset_pipe dut(clk, rst, in_valid, in_data, out_valid, out_data);

    // A word enters on the first cycle of each group; the reset arrives two cycles later, while it is in the middle of the pipe.
    reg [0:N-1] vs   = 24'b100100000100100100000000;
    reg [0:N-1] rsts = 24'b001000000001001001000000;
    integer i, errors;
    reg v1m, v2m, ovm;
    reg [7:0] d1m, d2m, odm;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        errors = 0; v1m = 0; v2m = 0; ovm = 0; d1m = 0; d2m = 0; odm = 0;
        tick();
        rst = 0;
        for (i = 0; i < N; i = i + 1) begin
            rst = rsts[i]; in_valid = vs[i]; in_data = 8'h50 + i;
            tick();
            ovm = rst ? 1'b0 : v2m; odm = d2m; d2m = d1m; d1m = in_data;
            v2m = rst ? 1'b0 : v1m; v1m = rst ? 1'b0 : in_valid;
            if (out_valid !== ovm) begin
                $display("cycle %0d: out_valid expected %0d, got %0d (rst=%0d)", i + 1, ovm, out_valid, rst);
                errors = errors + 1;
            end else if (ovm && out_data !== odm) begin
                $display("cycle %0d: out_data expected %0d, got %0d", i + 1, odm, out_data);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
