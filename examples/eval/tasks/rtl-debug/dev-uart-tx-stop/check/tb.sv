module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1, start=0;
logic [7:0] data=8'd0;
logic tx, busy;
dev_uart_tx_stop dut(.*);
task tick; @(posedge clk); #1; endtask
task check_frame(input logic [7:0] expected_byte);
    integer b;
    begin
        // START bit
        if (tx !== 1'b0 || busy !== 1'b1)
            $fatal(1, "FAIL start bit tx=%b busy=%b", tx, busy);
        tick;
        // 8 DATA bits LSB-first
        for (b = 0; b < 8; b = b + 1) begin
            if (tx !== expected_byte[b] || busy !== 1'b1)
                $fatal(1, "FAIL data bit %0d tx=%b exp=%b busy=%b", b, tx, expected_byte[b], busy);
            tick;
        end
        // STOP bit: tx must be 1 AND busy must still be 1 for 1 full cycle
        if (tx !== 1'b1 || busy !== 1'b1)
            $fatal(1, "FAIL stop bit missing tx=%b busy=%b", tx, busy);
        tick;
        // Now in IDLE
        if (tx !== 1'b1 || busy !== 1'b0)
            $fatal(1, "FAIL post-stop idle tx=%b busy=%b", tx, busy);
    end
endtask
initial begin
    tick; rst=0;
    if (tx !== 1'b1 || busy !== 1'b0)
        $fatal(1, "FAIL reset tx=%b busy=%b", tx, busy);

    // Frame 1: 0x55
    data = 8'h55; start = 1'b1;
    tick; start = 1'b0;
    check_frame(8'h55);

    // Frame 2 immediately upon IDLE: 0x2A
    data = 8'h2A; start = 1'b1;
    tick; start = 1'b0;
    check_frame(8'h2A);

    $display("PASS dev-uart-tx-stop"); $finish;
end
endmodule
