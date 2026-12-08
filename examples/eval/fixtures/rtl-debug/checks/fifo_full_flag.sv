module public_repro;
    reg clk = 0, rst = 1, wr_en = 0, rd_en = 0;
    reg [7:0] wr_data = 0;
    wire [7:0] rd_data;
    wire full, empty;
    fifo_full_flag dut(clk, rst, wr_en, wr_data, rd_en, rd_data, full, empty);

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        tick();
        if (full !== 0 || empty !== 1) $fatal(1, "Reset did not leave the FIFO empty and writable");
        rst = 0; wr_en = 1;
        for (integer i = 0; i < 8; i++) begin
            if (full !== 0) $fatal(1, "FIFO became full early");
            wr_data = 8'hc0 + i[7:0];
            tick();
        end
        if (full !== 1 || empty !== 0 || rd_data !== 8'hc0) $fatal(1, "Full state or head word invalid");
        wr_en = 0; rd_en = 1;
        repeat (8) tick();
        if (full !== 0 || empty !== 1) $fatal(1, "FIFO did not return to empty");
        $display("PASS"); $finish;
    end
endmodule
