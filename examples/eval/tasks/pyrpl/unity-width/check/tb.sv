module tb;
reg signed [7:0] x; wire signed [5:0] y; wire ov;
red_pitaya_saturate #(.BITS_IN(8),.BITS_OUT(6),.SHIFT(2)) dut(x,y,ov);
integer i; initial begin for(i=-128;i<128;i=i+1) begin x=i; #1; if($signed(y)!==(i>>>2) || ov!==0) $fatal(1,"FAIL shift"); end $display("PASS"); end
endmodule
