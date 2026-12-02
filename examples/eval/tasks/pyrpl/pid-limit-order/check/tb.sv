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
 wr(16'h108,32'h1000);
 wr(16'h124,32'h400); wr(16'h128,32'h200);
 drive(8191,y); if(y!==512) $fatal(1,"FAIL high input got %0d",y);
 drive(300,y); if(y!==512) $fatal(1,"FAIL mid input got %0d",y);
 drive(0,y); if(y!==512) $fatal(1,"FAIL zero input got %0d",y);
 drive(-8192,y); if(y!==512) $fatal(1,"FAIL low rail got %0d",y);
 wr(16'h124,32'h200);
 drive(-8192,y); if(y!==512) $fatal(1,"FAIL equal limits got %0d",y);
 wr(16'h124,32'hFFFFFC00);
 drive(-8192,y); if(y!==-1024) $fatal(1,"FAIL normal lower clip got %0d",y);
 drive(100,y); if(y!==100) $fatal(1,"FAIL normal pass got %0d",y);
 drive(8191,y); if(y!==512) $fatal(1,"FAIL normal upper clip got %0d",y);
 $display("PASS"); $finish; end
endmodule
