module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1, start=0, done_i=0;
logic active, ready;
fsm_default dut(.*);
task tick; @(posedge clk); #1; endtask
initial begin
    tick; rst=0;
    if(!ready || active) $fatal(1,"FAIL reset ready=%b active=%b",ready,active);
    start=1; tick; start=0;
    if(!active || ready) $fatal(1,"FAIL enter WORK ready=%b active=%b",ready,active);
    done_i=1; tick; done_i=0;
    if(active || ready) $fatal(1,"FAIL enter WAIT ready=%b active=%b",ready,active);
    tick;
    if(!ready || active) $fatal(1,"FAIL return IDLE ready=%b active=%b",ready,active);

    // Inject unlisted state encoding
    force dut.state = 2'b11;
    #1;
    release dut.state;
    if(ready || active) $fatal(1,"FAIL unlisted state outputs ready=%b active=%b",ready,active);
    tick;
    if(!ready || active) $fatal(1,"FAIL did not recover to IDLE ready=%b active=%b",ready,active);
    start=1; tick; start=0;
    if(!active || ready) $fatal(1,"FAIL restart after recovery ready=%b active=%b",ready,active);
    $display("PASS fsm-default"); $finish;
end
endmodule
