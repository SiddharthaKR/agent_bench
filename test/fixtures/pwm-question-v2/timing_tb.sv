`timescale 1ns/1ps
module timing_tb;
  reg clk=0, rst=1;
  reg [7:0] duty=0;
  wire pwm_out;
  pwm_gen dut(clk,rst,duty,pwm_out);
  always #5 clk=~clk;
  integer frame=0, held=0, expected_out=0, next_frame, next_held;
  integer phase,j,k,minimum=999,maximum=0;
  reg previous_out;
  task step(input integer reset_value,input integer input_duty);
    begin
      @(negedge clk);
      previous_out=pwm_out;
      rst=reset_value; duty=input_duty;
      #1;
      if(pwm_out!==previous_out) $fatal(1,"output changed between edges");
      if(reset_value) begin next_frame=0; next_held=0; expected_out=0; end
      else begin
        expected_out=(frame<held);
        next_frame=(frame+1)%256;
        next_held=(frame==255)?input_duty:held;
      end
      @(posedge clk); #1;
      if(dut.cnt!==next_frame[7:0] || dut.duty_q!==next_held[7:0] || pwm_out!==expected_out[0])
        $fatal(1,"frame=%0d held=%0d input=%0d: got cnt=%0d q=%0d out=%0d expected cnt=%0d q=%0d out=%0d",frame,held,input_duty,dut.cnt,dut.duty_q,pwm_out,next_frame,next_held,expected_out);
      frame=next_frame; held=next_held;
    end
  endtask
  initial begin
    // Avoid checking initial X state before the first synchronous reset.
    @(posedge clk); #1;
    for(phase=0;phase<256;phase=phase+1) begin
      step(1,0);
      for(k=0;k<phase;k=k+1) step(0,0);
      j=0;
      while(pwm_out!==1'b1 && j<258) begin step(0,255); j=j+1; end
      if(j!=257-phase) $fatal(1,"phase-dependent latency: phase=%0d got=%0d expected=%0d",phase,j,257-phase);
      if(j<minimum) minimum=j;
      if(j>maximum) maximum=j;
      if(phase==0 || phase==1 || phase==128 || phase==255)
        $display("PHASE %0d INPUT_TO_FIRST_USE %0d edges",phase,j);
    end
    // A transient input away from terminal count is not captured.
    step(1,0);
    repeat(257) step(0,255);
    step(0,17); step(0,255);
    if(held!=255) $fatal(1,"transient input captured away from maximum");
    while(frame!=100) step(0,255);
    step(0,0);
    if(pwm_out!==1 || held!=255) $fatal(1,"zero duty applied before capture");
    while(frame!=0) step(0,0);
    if(held!=0 || pwm_out!==0) $fatal(1,"terminal capture mismatch");
    repeat(256) begin step(0,0); if(pwm_out!==0) $fatal(1,"zero-duty frame not low"); end
    if(minimum!=2 || maximum!=257) $fatal(1,"incorrect latency range");
    $display("PASS default WIDTH=8; frame=256; capture at old cnt=255; registered comparison; latency range=2..257; conditional zero and transient input");
    $finish;
  end
endmodule
