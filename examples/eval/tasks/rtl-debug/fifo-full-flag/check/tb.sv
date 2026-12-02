module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1, wr_en=0, rd_en=0;
logic [7:0] wr_data=0, rd_data;
logic full, empty;
fifo_full_flag dut(.*);
task tick; @(posedge clk); #1; endtask
integer i;
initial begin
    tick; rst=0;
    if(empty !== 1'b1 || full !== 1'b0)
        $fatal(1,"FAIL reset empty=%b full=%b",empty,full);

    // Write 4 entries, then read 4 entries to offset pointers from 0
    for(i=0; i<4; i=i+1) begin
        wr_en=1; wr_data=8'h10+i[7:0];
        tick;
    end
    wr_en=0;
    if(empty !== 1'b0 || full !== 1'b0)
        $fatal(1,"FAIL partial4 empty=%b full=%b",empty,full);

    for(i=0; i<4; i=i+1) begin
        if(rd_data !== (8'h10+i[7:0])) $fatal(1,"FAIL read4 idx=%0d got=%h",i,rd_data);
        rd_en=1;
        tick;
    end
    rd_en=0;
    if(empty !== 1'b1 || full !== 1'b0)
        $fatal(1,"FAIL drained4 empty=%b full=%b",empty,full);

    // Fill all 8 entries across wrap boundary (pointers at 4 -> 12)
    for(i=0; i<8; i=i+1) begin
        if(full !== 1'b0) $fatal(1,"FAIL premature full at %0d",i);
        wr_en=1; wr_data=8'hA0+i[7:0];
        tick;
    end
    wr_en=0;
    if(full !== 1'b1 || empty !== 1'b0)
        $fatal(1,"FAIL full8 empty=%b full=%b",empty,full);

    // Attempt 9th write while full: must be ignored
    wr_en=1; wr_data=8'hEE; tick; wr_en=0;

    // Drain all 8 entries and verify order
    for(i=0; i<8; i=i+1) begin
        if(empty !== 1'b0) $fatal(1,"FAIL premature empty at %0d",i);
        if(rd_data !== (8'hA0+i[7:0])) $fatal(1,"FAIL read8 idx=%0d got=%h",i,rd_data);
        rd_en=1;
        tick;
    end
    rd_en=0;
    if(empty !== 1'b1 || full !== 1'b0)
        $fatal(1,"FAIL final empty=%b full=%b",empty,full);

    $display("PASS fifo-full-flag"); $finish;
end
endmodule
