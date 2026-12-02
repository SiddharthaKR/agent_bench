module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1;
logic s_axis_tvalid=0, s_axis_tready;
logic [15:0] s_axis_tdata=0;
logic s_axis_tlast=0;
logic m_axis_tvalid, m_axis_tready=1;
logic [15:0] m_axis_tdata;
logic m_axis_tlast;
axis_tlast_drop dut(.*);
task tick; @(posedge clk); #1; endtask
initial begin
    tick; rst=0;
    if(m_axis_tvalid !== 1'b0 || m_axis_tlast !== 1'b0 || s_axis_tready !== 1'b1)
        $fatal(1,"FAIL reset valid=%b last=%b ready=%b",m_axis_tvalid,m_axis_tlast,s_axis_tready);

    // Beat 1: tlast=0
    s_axis_tvalid=1; s_axis_tdata=16'h1111; s_axis_tlast=0; m_axis_tready=1;
    tick;
    if(!m_axis_tvalid || m_axis_tdata !== 16'h1111 || m_axis_tlast !== 1'b0)
        $fatal(1,"FAIL beat1 valid=%b data=%h last=%b",m_axis_tvalid,m_axis_tdata,m_axis_tlast);

    // Beat 2: tlast=1 while downstream stalls on next cycle
    s_axis_tdata=16'h2222; s_axis_tlast=1; m_axis_tready=1;
    tick;
    if(!m_axis_tvalid || m_axis_tdata !== 16'h2222 || m_axis_tlast !== 1'b1)
        $fatal(1,"FAIL beat2 valid=%b data=%h last=%b",m_axis_tvalid,m_axis_tdata,m_axis_tlast);

    // Hold beat 2 under backpressure while upstream tries to drive beat 3
    m_axis_tready=0; s_axis_tdata=16'h3333; s_axis_tlast=0;
    #1;
    if(s_axis_tready !== 1'b0) $fatal(1,"FAIL s_axis_tready high under stall");
    tick;
    if(!m_axis_tvalid || m_axis_tdata !== 16'h2222 || m_axis_tlast !== 1'b1)
        $fatal(1,"FAIL stall changed beat2 data=%h last=%b",m_axis_tdata,m_axis_tlast);

    // Release backpressure, accept beat 3 (tlast=0)
    m_axis_tready=1;
    tick;
    if(!m_axis_tvalid || m_axis_tdata !== 16'h3333 || m_axis_tlast !== 1'b0)
        $fatal(1,"FAIL beat3 valid=%b data=%h last=%b",m_axis_tvalid,m_axis_tdata,m_axis_tlast);

    // Idle cycle
    s_axis_tvalid=0; s_axis_tdata=16'h0000; s_axis_tlast=0;
    tick;
    if(m_axis_tvalid !== 1'b0) $fatal(1,"FAIL idle valid=%b",m_axis_tvalid);

    $display("PASS axis-tlast-drop"); $finish;
end
endmodule
