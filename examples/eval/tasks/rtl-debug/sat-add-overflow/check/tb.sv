module tb;
logic signed [7:0] a, b, sum;
sat_add_overflow dut(.*);
task check(input logic signed [7:0] va, input logic signed [7:0] vb, input logic signed [7:0] exp);
    a = va; b = vb;
    #1;
    if(sum !== exp) $fatal(1,"FAIL %0d + %0d got %0d expected %0d",va,vb,sum,exp);
endtask
initial begin
    check(8'sd0,    8'sd0,    8'sd0);
    check(8'sd40,   8'sd50,   8'sd90);
    check(-8'sd40,  -8'sd50,  -8'sd90);
    check(8'sd100,  -8'sd30,  8'sd70);
    check(-8'sd100, 8'sd30,   -8'sd70);
    check(8'sd127,  8'sd0,    8'sd127);
    check(-8'sd128, 8'sd0,    -8'sd128);
    check(8'sd127,  -8'sd128, -8'sd1);
    check(8'sd64,   8'sd63,   8'sd127);
    check(-8'sd64,  -8'sd64,  -8'sd128);

    // Positive overflow -> +127
    check(8'sd100,  8'sd50,   8'sd127);
    check(8'sd127,  8'sd1,    8'sd127);
    check(8'sd127,  8'sd127,  8'sd127);

    // Negative overflow -> -128
    check(-8'sd100, -8'sd50,  -8'sd128);
    check(-8'sd128, -8'sd1,   -8'sd128);
    check(-8'sd128, -8'sd128, -8'sd128);

    $display("PASS sat-add-overflow"); $finish;
end
endmodule
