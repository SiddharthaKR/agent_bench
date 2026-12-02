module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1, en=0;
logic [3:0] gray;
dev_gray_counter dut(.*);
task tick; @(posedge clk); #1; endtask
integer i, b, ones;
logic [3:0] prev_gray, expected, diff;
initial begin
    tick; rst=0;
    if (gray !== 4'd0) $fatal(1, "FAIL reset gray=%b", gray);

    // Hold when en=0
    tick;
    if (gray !== 4'd0) $fatal(1, "FAIL disabled gray=%b", gray);

    // Step through all 16 states and verify Gray encoding + 1-bit transition
    en = 1;
    prev_gray = gray;
    for (i = 1; i <= 16; i = i + 1) begin
        tick;
        expected = i[3:0] ^ (i[3:0] >> 1);
        if (gray !== expected)
            $fatal(1, "FAIL step %0d gray=%b expected=%b", i, gray, expected);
        diff = gray ^ prev_gray;
        ones = 0;
        for (b = 0; b < 4; b = b + 1)
            ones = ones + diff[b];
        if (ones !== 1)
            $fatal(1, "FAIL non-Gray transition step %0d prev=%b curr=%b", i, prev_gray, gray);
        prev_gray = gray;
    end

    $display("PASS dev-gray-counter"); $finish;
end
endmodule
