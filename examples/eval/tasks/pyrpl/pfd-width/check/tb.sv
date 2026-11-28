module tb;
reg clk=0; always #5 clk=~clk;
task tick; @(posedge clk); #1; endtask;
reg rst=0,a=0,b=0; wire [4:0] q;
red_pitaya_pfd_block #(.OUTBITS(5),.ISR(1)) dut(rst,clk,a,b,q);
initial begin tick; rst=1; repeat(6) begin a=1;tick;a=0;tick;end if(q!==3 || $bits(dut.integral_o)!=5) $fatal(1,"FAIL width"); b=1;tick;if(q!==2) $fatal(1,"FAIL decrement"); $display("PASS");$finish;end
endmodule
