module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1,s_valid=0,s_ready,m_valid,m_ready=0;
logic [7:0] s_data=0,m_data;
stream_deadlock dut(.*);
task tick; @(posedge clk); #1; endtask
initial begin
    tick; rst=0;
    s_valid=1; s_data=8'h5A; #1;
    if(!s_ready) $fatal(1,"FAIL empty stage not ready");
    tick; s_valid=0;
    if(!m_valid || m_data !== 8'h5A) $fatal(1,"FAIL first transfer valid=%b data=%h",m_valid,m_data);
    tick;
    if(!m_valid || m_data !== 8'h5A || s_ready) $fatal(1,"FAIL stalled payload changed");
    m_ready=1; #1;
    if(!s_ready) $fatal(1,"FAIL simultaneous consume/refill not ready");
    tick;
    if(m_valid) $fatal(1,"FAIL output valid did not clear");
    $display("PASS valid-ready-deadlock"); $finish;
end
endmodule
