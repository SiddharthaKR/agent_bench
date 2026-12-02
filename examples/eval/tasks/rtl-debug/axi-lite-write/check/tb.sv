module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1;
logic [3:0] s_axi_awaddr=0;
logic s_axi_awvalid=0, s_axi_awready;
logic [31:0] s_axi_wdata=0;
logic s_axi_wvalid=0, s_axi_wready;
logic [1:0] s_axi_bresp;
logic s_axi_bvalid, s_axi_bready=0;
logic [31:0] reg0, reg1;
axi_lite_write dut(.*);
task tick; @(posedge clk); #1; endtask
task send_aw(input logic [3:0] addr);
    integer cyc;
    s_axi_awaddr = addr;
    s_axi_awvalid = 1'b1;
    #1;
    cyc = 0;
    while (!s_axi_awready && cyc < 5) begin
        cyc = cyc + 1;
        tick;
    end
    if (!s_axi_awready) $fatal(1,"FAIL awready timeout");
    tick;
    s_axi_awvalid = 1'b0;
    s_axi_awaddr = 4'h0;
endtask
task send_w(input logic [31:0] data);
    integer cyc;
    s_axi_wdata = data;
    s_axi_wvalid = 1'b1;
    #1;
    cyc = 0;
    while (!s_axi_wready && cyc < 5) begin
        cyc = cyc + 1;
        tick;
    end
    if (!s_axi_wready) $fatal(1,"FAIL wready timeout");
    tick;
    s_axi_wvalid = 1'b0;
    s_axi_wdata = 32'd0;
endtask
task wait_b;
    integer cyc;
    cyc = 0;
    while (!s_axi_bvalid && cyc < 5) begin
        tick;
        cyc = cyc + 1;
    end
    if (!s_axi_bvalid) $fatal(1,"FAIL bvalid timeout");
    if (s_axi_bresp !== 2'b00) $fatal(1,"FAIL bresp=%b",s_axi_bresp);
    s_axi_bready = 1'b1;
    tick;
    s_axi_bready = 1'b0;
    if (s_axi_bvalid) $fatal(1,"FAIL bvalid did not clear");
endtask
initial begin
    tick; rst=0;
    if(reg0 !== 32'd0 || reg1 !== 32'd0 || s_axi_bvalid !== 1'b0)
        $fatal(1,"FAIL reset reg0=%h reg1=%h bvalid=%b",reg0,reg1,s_axi_bvalid);

    // 1) Simultaneous AW and W
    s_axi_awaddr=4'h0; s_axi_awvalid=1;
    s_axi_wdata=32'h11223344; s_axi_wvalid=1;
    #1;
    if(!s_axi_awready || !s_axi_wready) $fatal(1,"FAIL simul not ready");
    tick;
    s_axi_awvalid=0; s_axi_wvalid=0;
    wait_b;
    if(reg0 !== 32'h11223344) $fatal(1,"FAIL simul reg0=%h",reg0);

    // 2) AW before W (with idle gap)
    send_aw(4'h4);
    tick;
    if(s_axi_bvalid) $fatal(1,"FAIL premature bvalid before wvalid");
    send_w(32'hAABBCCDD);
    wait_b;
    if(reg1 !== 32'hAABBCCDD) $fatal(1,"FAIL aw-first reg1=%h",reg1);

    // 3) W before AW
    send_w(32'h55667788);
    if(s_axi_bvalid) $fatal(1,"FAIL premature bvalid before awvalid");
    send_aw(4'h0);
    wait_b;
    if(reg0 !== 32'h55667788 || reg1 !== 32'hAABBCCDD)
        $fatal(1,"FAIL w-first reg0=%h reg1=%h",reg0,reg1);

    $display("PASS axi-lite-write"); $finish;
end
endmodule
