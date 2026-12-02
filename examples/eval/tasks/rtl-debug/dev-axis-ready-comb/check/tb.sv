module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1;
logic s_axis_tvalid=0, s_axis_tready;
logic [7:0] s_axis_tdata=8'd0;
logic m_axis_tvalid, m_axis_tready=0;
logic [15:0] m_axis_tdata;
dev_axis_ready_comb dut(.*);
task tick; @(posedge clk); #1; endtask
task send_byte_wait_ready(input logic [7:0] d);
    integer cyc;
    cyc = 0;
    while (!s_axis_tready && cyc < 5) begin
        tick;
        cyc = cyc + 1;
    end
    if (!s_axis_tready) $fatal(1, "FAIL s_axis_tready stayed low while waiting to assert tvalid");
    s_axis_tdata  = d;
    s_axis_tvalid = 1'b1;
    #1;
    if (!s_axis_tready) $fatal(1, "FAIL s_axis_tready dropped when tvalid asserted");
    tick;
    s_axis_tvalid = 1'b0;
endtask
initial begin
    tick; rst=0;
    if (m_axis_tvalid !== 1'b0 || s_axis_tready !== 1'b1)
        $fatal(1, "FAIL reset m_valid=%b s_ready=%b", m_axis_tvalid, s_axis_tready);

    // Send 0xAA, 0xBB with a master that waits for s_axis_tready before asserting tvalid
    send_byte_wait_ready(8'hAA);
    if (m_axis_tvalid !== 1'b0) $fatal(1, "FAIL premature m_valid after 1 byte");
    send_byte_wait_ready(8'hBB);
    if (m_axis_tvalid !== 1'b1 || m_axis_tdata !== 16'hBBAA)
        $fatal(1, "FAIL packed m_valid=%b m_data=%h", m_axis_tvalid, m_axis_tdata);

    // Backpressure: m_axis_tready=0 must stall s_axis_tready=0 and hold output
    if (s_axis_tready !== 1'b0) $fatal(1, "FAIL s_ready high during backpressure");
    tick;
    if (m_axis_tvalid !== 1'b1 || m_axis_tdata !== 16'hBBAA)
        $fatal(1, "FAIL output changed during stall");

    // Downstream ready=1 must expose s_axis_tready=1 even while s_axis_tvalid=0
    m_axis_tready = 1'b1; #1;
    if (s_axis_tready !== 1'b1) $fatal(1, "FAIL s_ready low when m_ready=1 and s_valid=0");

    // Simultaneous drain and accept next low byte
    s_axis_tdata = 8'h11; s_axis_tvalid = 1'b1;
    tick;
    s_axis_tvalid = 1'b0; m_axis_tready = 1'b0;
    if (m_axis_tvalid !== 1'b0) $fatal(1, "FAIL m_valid did not clear after drain");
    send_byte_wait_ready(8'h22);
    if (m_axis_tvalid !== 1'b1 || m_axis_tdata !== 16'h2211)
        $fatal(1, "FAIL second word m_valid=%b m_data=%h", m_axis_tvalid, m_axis_tdata);

    $display("PASS dev-axis-ready-comb"); $finish;
end
endmodule
