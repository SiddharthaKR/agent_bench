module public_repro;
    localparam int N = 24;
    reg clk = 0, rst = 1, en = 0;
    wire [7:0] count;
    wire tick;
    d2_cnt_top #(.W(8), .DIV(4)) dut(clk, rst, en, count, tick);

    reg [0:N-1] ens = 24'b111111111111000111110000;
    integer i, errors, mcount, mphase;
    reg mtick;

    task tick_clk;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        errors = 0; mcount = 0; mphase = 0;
        tick_clk();
        rst = 0;
        for (i = 0; i < N; i = i + 1) begin
            en = ens[i];
            #1;
            mtick = en && (mphase == 3);
            if (count !== mcount[7:0]) begin
                $display("cycle %0d: count expected %0d, got %0d (en=%0d)", i, mcount[7:0], count, en);
                errors = errors + 1;
            end
            if (tick !== mtick) begin
                $display("cycle %0d: tick expected %0d, got %0d (en=%0d, enabled cycles so far=%0d)", i, mtick, tick, en, mcount);
                errors = errors + 1;
            end
            tick_clk();
            if (en) begin
                mcount = mcount + 1;
                mphase = (mphase == 3) ? 0 : mphase + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
