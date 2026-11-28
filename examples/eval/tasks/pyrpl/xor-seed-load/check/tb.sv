module tb;
reg clk=0; always #5 clk=~clk;
task tick; @(posedge clk); #1; endtask;
reg rst=0,load=1;wire [7:0] q;reg [7:0] a=9,b=26,c=77;
red_pitaya_prng_xor #(.B1(1),.B2(2),.B3(1),.STATEBITS(8),.OUTBITS(8)) dut(.clk_i(clk),.reset_i(rst),.signal_o(q),.load_i(load),.seed1_i(a),.seed2_i(b),.seed3_i(c));
initial begin tick;if(q!==3)$fatal(1,"FAIL reset");rst=1;tick;if(q!==c)$fatal(1,"FAIL load");load=0;tick;if(q!==(b^(b>>1)))$fatal(1,"FAIL seed2");tick;b=a^(a<<2);if(q!==(b^(b>>1)))$fatal(1,"FAIL seed1");$display("PASS");$finish;end
endmodule
