module tb;
reg signed [7:0] x;wire signed [3:0] q; wire ov;
red_pitaya_saturate #(.BITS_IN(8),.BITS_OUT(4),.SHIFT(1),.SYMMETRIC(1)) dut(x,q,ov);
integer i,n;initial begin for(i=-128;i<128;i=i+1)begin x=i;#1;n=i>>>1;if($signed(q)!==(n>7?7:n< -7?-7:n) || ov!==(n>7 || n< -7))$fatal(1,"FAIL symmetric");end $display("PASS");end
endmodule
