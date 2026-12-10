module public_repro;
    localparam int N = 20;
    reg clk = 0, rst = 1, en = 0;
    wire [7:0] count;
    wire wrap;
    d2_integ_wrapcnt_top #(.W(8), .LIMIT(5)) dut(clk, rst, en, count, wrap);

    reg [0:N-1] ens = 20'b11111111110111111111;
    integer i, errors, mcount;
    reg ewrap;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        errors = 0; mcount = 0;
        tick();
        rst = 0;
        for (i = 0; i < N; i = i + 1) begin
            en = ens[i];
            #1;
            ewrap = (mcount == 4);
            if (count !== mcount) begin
                $display("cycle %0d: count expected %0d, got %0d (en=%0d)", i, mcount, count, en);
                errors = errors + 1;
            end
            if (wrap !== ewrap) begin
                $display("cycle %0d: wrap expected %0d, got %0d (en=%0d)", i, ewrap, wrap, en);
                errors = errors + 1;
            end
            tick();
            if (en) mcount = (mcount == 4) ? 0 : mcount + 1;
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
