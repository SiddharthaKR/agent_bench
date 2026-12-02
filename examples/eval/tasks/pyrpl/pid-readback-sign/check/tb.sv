module tb;
reg clk=0; always #5 clk=~clk;
reg rstn=0; reg signed [13:0] din=0; wire signed [13:0] dout, dd;
reg [15:0] addr=0; reg wen=0, ren=0; reg [31:0] wdata=0; wire ack; wire [31:0] rdata;
red_pitaya_pid_block dut(.clk_i(clk),.rstn_i(rstn),.sync_i(1'b1),.dat_i(din),.dat_o(dout),.diff_dat_i(14'sd0),.diff_dat_o(dd),.addr(addr),.wen(wen),.ren(ren),.ack(ack),.rdata(rdata),.wdata(wdata));
// the unused derivative sum is undriven in simulation; hold it at zero as synthesis does
initial force dut.kd_reg_s = 0;
task wr(input [15:0] a, input [31:0] d); begin @(posedge clk); #1 addr=a; wdata=d; wen=1; @(posedge clk); #1 wen=0; end endtask
task rd(input [15:0] a, output [31:0] d); begin @(posedge clk); #1 addr=a; ren=1; @(posedge clk); #1 ren=0; @(posedge clk); #1 d=rdata; end endtask
task drive(input signed [13:0] x, output signed [13:0] y); begin din=x; repeat(8) @(posedge clk); #1 y=dout; end endtask
reg [31:0] r; reg signed [13:0] y;
initial begin repeat(3) @(posedge clk); #1 rstn=1;
 rd(16'h124,r); if(r!==32'hFFFFE000) $fatal(1,"FAIL reset min readback got %h",r);
 rd(16'h128,r); if(r!==32'h00001FFF) $fatal(1,"FAIL reset max readback got %h",r);
 wr(16'h104,32'hFFFFFC18); rd(16'h104,r); if(r!==32'hFFFFFC18) $fatal(1,"FAIL negative setpoint got %h",r);
 wr(16'h104,32'h3E8); rd(16'h104,r); if(r!==32'h3E8) $fatal(1,"FAIL positive setpoint got %h",r);
 wr(16'h124,32'hFFFFF000); rd(16'h124,r); if(r!==32'hFFFFF000) $fatal(1,"FAIL negative min got %h",r);
 wr(16'h128,32'hFFFFFFFF); rd(16'h128,r); if(r!==32'hFFFFFFFF) $fatal(1,"FAIL negative max got %h",r);
 wr(16'h128,32'h1000); rd(16'h128,r); if(r!==32'h1000) $fatal(1,"FAIL positive max got %h",r);
 $display("PASS"); $finish; end
endmodule
