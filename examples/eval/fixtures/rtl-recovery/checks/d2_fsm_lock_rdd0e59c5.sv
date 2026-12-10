module public_repro;
    localparam int N = 16;
    reg clk = 0, rst = 1, en = 0, relock = 0;
    reg [1:0] digit = 0;
    wire open;
    d2_fsm_lock dut(clk, rst, en, relock, digit, open);

    // Per cycle: digit entered, whether it is entered (en), relock request. The code is 1, 3, 2.
    reg [1:0] digits [0:N-1];
    reg [0:N-1] ens     = 16'b1011100000110000;
    reg [0:N-1] relocks = 16'b0000001000000100;
    integer i, errors, st;
    reg eopen;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        digits[0]=1;  digits[1]=0;  digits[2]=3;  digits[3]=2;
        digits[4]=0;  digits[5]=1;  digits[6]=0;  digits[7]=2;
        digits[8]=3;  digits[9]=1;  digits[10]=1; digits[11]=3;
        digits[12]=0; digits[13]=0; digits[14]=2; digits[15]=0;
        errors = 0; st = 0;
        tick();
        rst = 0;
        for (i = 0; i < N; i = i + 1) begin
            digit = digits[i]; en = ens[i]; relock = relocks[i];
            tick();
            case (st)
                0: if (en && digit == 1) st = 1;
                1: if (en) st = (digit == 3) ? 2 : (digit == 1) ? 1 : 0;
                2: if (en) st = (digit == 2) ? 3 : (digit == 1) ? 1 : 0;
                default: if (relock) st = 0;
            endcase
            eopen = (st == 3);
            if (open !== eopen) begin
                $display("cycle %0d: open expected %0d, got %0d (en=%0d, digit=%0d, relock=%0d)", i + 1, eopen, open, en, digit, relock);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
