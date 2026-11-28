module tb;
reg signed [7:0] x; wire signed [3:0] y; wire ov,neg;
red_pitaya_saturate #(.BITS_IN(8),.BITS_OUT(4),.SHIFT(1)) dut(.input_i(x),.output_o(y),.overflow(ov),.negative_clip(neg));
integer i,n; initial begin for(i=-128;i<128;i=i+1) begin x=i; #1; n=i>>>1;
if(neg !== (n < -8) || ov !== (n < -8 || n > 7) || $signed(y) !== (n < -8 ? -8 : n > 7 ? 7 : n)) $fatal(1,"FAIL clip at %d",i); end $display("PASS"); end
endmodule
