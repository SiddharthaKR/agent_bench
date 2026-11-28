module tb;
reg clk=0; always #5 clk=~clk;
task tick; @(posedge clk); #1; endtask;
reg rst=0,a=0,b=0; wire signed [13:0] q;
red_pitaya_pfd_block dut(rst,clk,a,b,q);
initial begin tick;rst=1;repeat(8200)begin a=1;tick;a=0;tick;end if(q!==8191)$fatal(1,"FAIL positive rail"); b=1;tick;if(q!==8190)$fatal(1,"FAIL release"); rst=0;tick;rst=1;b=0;tick;
repeat(8200)begin b=1;tick;b=0;tick;end if(q!==-8192)$fatal(1,"FAIL negative rail");a=1;b=1;tick;if(q!==-8192)$fatal(1,"FAIL simultaneous"); b=0;a=0;tick;a=1;tick;if(q!==-8191)$fatal(1,"FAIL release");$display("PASS");$finish;end
endmodule
