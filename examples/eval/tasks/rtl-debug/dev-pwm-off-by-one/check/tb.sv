module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1, en=0;
logic [3:0] duty=4'd0;
logic pwm;
dev_pwm_off_by_one dut(.*);
task tick; @(posedge clk); #1; endtask
task check_period(input logic [3:0] d);
    integer i, highs;
    duty = d;
    #1;
    highs = 0;
    for (i = 0; i < 8; i = i + 1) begin
        if (pwm !== (i < d))
            $fatal(1, "FAIL duty=%0d step=%0d pwm=%b", d, i, pwm);
        if (pwm) highs = highs + 1;
        tick;
    end
    if (highs !== d)
        $fatal(1, "FAIL duty=%0d highs=%0d", d, highs);
endtask
initial begin
    tick; rst=0;
    if (pwm !== 1'b0) $fatal(1, "FAIL disabled pwm=%b", pwm);

    en = 1;
    check_period(4'd0);
    check_period(4'd3);
    check_period(4'd7);
    check_period(4'd8);

    // Disable mid-cycle forces pwm low
    duty = 4'd8; #1;
    if (pwm !== 1'b1) $fatal(1, "FAIL expected pwm high");
    en = 0; #1;
    if (pwm !== 1'b0) $fatal(1, "FAIL pwm high when en=0");

    $display("PASS dev-pwm-off-by-one"); $finish;
end
endmodule
