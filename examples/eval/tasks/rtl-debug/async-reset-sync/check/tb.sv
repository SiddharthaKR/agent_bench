module tb;
logic clk=0; always #5 clk=~clk;
logic async_rst=0, sync_rst;
async_reset_sync dut(.*);
initial begin
    // Initial clock edge with async_rst=0, then assert async_rst asynchronously
    @(posedge clk); #2;
    async_rst = 1'b1;
    #1;
    if(sync_rst !== 1'b1) $fatal(1,"FAIL async assert sync_rst=%b",sync_rst);

    // Hold across a rising clock edge
    @(posedge clk); #1;
    if(sync_rst !== 1'b1) $fatal(1,"FAIL held sync_rst=%b",sync_rst);

    // Deassert async_rst between clock edges (at #2 after posedge)
    #1;
    async_rst = 1'b0;
    #1;
    if(sync_rst !== 1'b1) $fatal(1,"FAIL async deassert sync_rst=%b",sync_rst);

    // First posedge after deassert: 2-flop chain must still keep sync_rst=1
    @(posedge clk); #1;
    if(sync_rst !== 1'b1) $fatal(1,"FAIL released after 1 clock sync_rst=%b",sync_rst);

    // Second posedge after deassert: sync_rst releases synchronously to 0
    @(posedge clk); #1;
    if(sync_rst !== 1'b0) $fatal(1,"FAIL did not release after 2 clocks sync_rst=%b",sync_rst);

    // Re-assert asynchronously again to verify glitch/retrigger behavior
    #2;
    async_rst = 1'b1;
    #1;
    if(sync_rst !== 1'b1) $fatal(1,"FAIL reassert sync_rst=%b",sync_rst);

    $display("PASS async-reset-sync"); $finish;
end
endmodule
