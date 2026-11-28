module tb;
reg clk=0; always #5 clk=~clk;
task tick; @(posedge clk); #1; endtask;
reg rst=0;wire [7:0] q;
red_pitaya_prng_lehmer #(.A(1),.B(1),.SEED(2),.STATEBITS(8),.OUTBITS(8),.DECIMATION(3)) dut(clk,rst,q);
integer i;initial begin repeat(2) begin rst=0;tick;rst=1;for(i=1;i<12;i=i+1)begin tick;if(q!==2+i/3)$fatal(1,"FAIL cadence");end end $display("PASS");$finish;end
endmodule
