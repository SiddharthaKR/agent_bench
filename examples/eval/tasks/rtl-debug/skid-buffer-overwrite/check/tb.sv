module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1;
logic s_valid=0, s_ready;
logic [7:0] s_data=0;
logic m_valid, m_ready=1;
logic [7:0] m_data;
skid_buffer_overwrite dut(.*);
task tick; @(posedge clk); #1; endtask
initial begin
    tick; rst=0;
    if(m_valid !== 1'b0 || s_ready !== 1'b1)
        $fatal(1,"FAIL reset m_valid=%b s_ready=%b",m_valid,s_ready);

    // 1) Normal pass-through
    s_valid=1; s_data=8'h11; m_ready=1;
    tick;
    if(!m_valid || m_data !== 8'h11) $fatal(1,"FAIL pass1 data=%h",m_data);

    // 2) Send B1 into m_data while m_ready=1, then stall downstream while sending B2
    s_data=8'hA1;
    tick;
    if(!m_valid || m_data !== 8'hA1) $fatal(1,"FAIL B1 arrival data=%h",m_data);

    m_ready=0; s_valid=1; s_data=8'hB2;
    #1;
    if(!s_ready) $fatal(1,"FAIL s_ready should still be 1 for skid slot");
    tick;
    s_valid=0; s_data=8'h00;

    // Under stall, m_data must STILL be 8'hA1 and s_ready must now be 0 (2 entries full)
    if(!m_valid || m_data !== 8'hA1)
        $fatal(1,"FAIL overwrite under stall m_valid=%b m_data=%h",m_valid,m_data);
    if(s_ready !== 1'b0)
        $fatal(1,"FAIL s_ready=%b when 2 entries occupied",s_ready);

    // Hold stall 1 more cycle
    tick;
    if(!m_valid || m_data !== 8'hA1 || s_ready !== 1'b0)
        $fatal(1,"FAIL hold cycle m_data=%h s_ready=%b",m_data,s_ready);

    // Resume downstream: B1 drains on posedge, B2 appears on output
    m_ready=1;
    tick;
    if(!m_valid || m_data !== 8'hB2)
        $fatal(1,"FAIL drain B2 m_valid=%b m_data=%h",m_valid,m_data);
    if(!s_ready)
        $fatal(1,"FAIL s_ready should reopen after skid drains");

    // Drain B2
    tick;
    if(m_valid !== 1'b0) $fatal(1,"FAIL end m_valid=%b",m_valid);

    $display("PASS skid-buffer-overwrite"); $finish;
end
endmodule
