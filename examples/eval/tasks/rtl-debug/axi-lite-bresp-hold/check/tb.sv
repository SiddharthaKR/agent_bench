module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1;
logic [3:0] s_axi_awaddr=0;
logic s_axi_awvalid=0, s_axi_awready;
logic [31:0] s_axi_wdata=0;
logic s_axi_wvalid=0, s_axi_wready;
logic [1:0] s_axi_bresp;
logic s_axi_bvalid, s_axi_bready=0;
logic [31:0] reg0;
axi_lite_bresp_hold dut(.*);
task tick; @(posedge clk); #1; endtask
initial begin
    tick; rst=0;
    if(reg0 !== 32'd0 || s_axi_bvalid !== 1'b0)
        $fatal(1,"FAIL reset reg0=%h bvalid=%b",reg0,s_axi_bvalid);

    // 1) Write with stalled bready=0 for 3 cycles
    s_axi_awaddr=4'h0; s_axi_awvalid=1;
    s_axi_wdata=32'hCAFEBABE; s_axi_wvalid=1;
    s_axi_bready=0;
    #1;
    if(!s_axi_awready || !s_axi_wready) $fatal(1,"FAIL not ready");
    tick;
    s_axi_awvalid=0; s_axi_wvalid=0;

    if(!s_axi_bvalid || s_axi_bresp !== 2'b00)
        $fatal(1,"FAIL bvalid not asserted bvalid=%b bresp=%b",s_axi_bvalid,s_axi_bresp);
    tick;
    if(!s_axi_bvalid || s_axi_bresp !== 2'b00)
        $fatal(1,"FAIL bvalid dropped while bready=0 (cyc 2)");
    if(s_axi_awready || s_axi_wready)
        $fatal(1,"FAIL ready asserted while bvalid pending");
    tick;
    if(!s_axi_bvalid || s_axi_bresp !== 2'b00)
        $fatal(1,"FAIL bvalid dropped while bready=0 (cyc 3)");

    // Complete handshake
    s_axi_bready=1;
    tick;
    s_axi_bready=0;
    if(s_axi_bvalid) $fatal(1,"FAIL bvalid did not clear after bready");
    if(reg0 !== 32'hCAFEBABE) $fatal(1,"FAIL reg0=%h",reg0);

    // 2) Second write with immediate bready=1
    s_axi_awaddr=4'h0; s_axi_awvalid=1;
    s_axi_wdata=32'h12345678; s_axi_wvalid=1;
    s_axi_bready=1;
    tick;
    s_axi_awvalid=0; s_axi_wvalid=0;
    if(!s_axi_bvalid || s_axi_bresp !== 2'b00)
        $fatal(1,"FAIL second write bvalid=%b bresp=%b",s_axi_bvalid,s_axi_bresp);
    tick;
    s_axi_bready=0;
    if(s_axi_bvalid) $fatal(1,"FAIL second write bvalid did not clear");
    if(reg0 !== 32'h12345678) $fatal(1,"FAIL second write reg0=%h",reg0);

    $display("PASS axi-lite-bresp-hold"); $finish;
end
endmodule
