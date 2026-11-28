module tb;
reg signed [3:0] a,b; wire signed [3:0] y,r; wire ov,ro;
red_pitaya_product_sat #(.BITS_IN1(4),.BITS_IN2(4),.BITS_OUT(4),.SHIFT(2),.ROUND(0)) dut(a,b,y,ov);
red_pitaya_product_sat #(.BITS_IN1(4),.BITS_IN2(4),.BITS_OUT(4),.SHIFT(2)) orig(a,b,r,ro);
integer i,j,n,m; initial begin for(i=-8;i<8;i=i+1) for(j=-8;j<8;j=j+1) begin a=i;b=j;#1;n=(i*j)>>>2;m=(i*j+2)>>>2;
if($signed(y)!==(n>7?7:n< -8?-8:n) || ov!==(n>7 || n< -8) || $signed(r)!==(m>7?7:m< -8?-8:m) || ro!==(m>7 || m< -8)) $fatal(1,"FAIL product"); end $display("PASS"); end
endmodule
