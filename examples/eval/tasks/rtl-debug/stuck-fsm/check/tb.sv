module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1,start=0,last=0,ack=0,busy,done;
stuck_fsm dut(.*);
task tick; @(posedge clk); #1; endtask
initial begin
    tick; rst=0; start=1; tick; start=0;
    if(!busy || done) $fatal(1,"FAIL did not enter RUN");
    last=1; tick; last=0;
    if(!done || busy) $fatal(1,"FAIL did not enter DONE");
    ack=1; tick; ack=0;
    if(done || busy) $fatal(1,"FAIL stuck in DONE after ack");
    start=1; tick; start=0;
    if(!busy) $fatal(1,"FAIL second transaction not accepted");
    $display("PASS stuck-fsm"); $finish;
end
endmodule
