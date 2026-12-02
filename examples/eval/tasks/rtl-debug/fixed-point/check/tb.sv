module tb;
logic signed [7:0] a_q17, b_q17; logic signed [7:0] y_q17;
fixed_point dut(.*);
task check(input signed [7:0] a,b,want); begin
    a_q17=a; b_q17=b; #1;
    if(y_q17!==want) $fatal(1,"FAIL a=%0d b=%0d got=%0d want=%0d",a,b,y_q17,want);
end endtask
initial begin
    check(8'sd64,  8'sd64,  8'sd32);
    check(-8'sd64, 8'sd64, -8'sd32);
    check(-8'sd64,-8'sd64,  8'sd32);
    check(8'sd32, -8'sd64, -8'sd16);
    $display("PASS fixed-point"); $finish;
end
endmodule
