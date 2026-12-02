module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1, noisy_in=0, clean_out;
dev_debounce_reset #(.STABLE_CYCLES(4)) dut(.*);
task tick; @(posedge clk); #1; endtask
integer i;
initial begin
    tick; rst=0;
    if (clean_out !== 1'b0) $fatal(1, "FAIL reset clean_out=%b", clean_out);

    // Hold high for 4 cycles immediately after reset: transitions on 4th cycle
    noisy_in = 1;
    for (i = 0; i < 3; i = i + 1) begin
        tick;
        if (clean_out !== 1'b0) $fatal(1, "FAIL early high %0d clean_out=%b", i, clean_out);
    end
    tick;
    if (clean_out !== 1'b1) $fatal(1, "FAIL did not assert after reset clean_out=%b", clean_out);

    // Hold low for 4 cycles: transitions back to 0 on 4th cycle
    noisy_in = 0;
    for (i = 0; i < 3; i = i + 1) begin
        tick;
        if (clean_out !== 1'b1) $fatal(1, "FAIL early low %0d clean_out=%b", i, clean_out);
    end
    tick;
    if (clean_out !== 1'b0) $fatal(1, "FAIL did not clear clean_out=%b", clean_out);

    // Glitch high for 3 cycles then drop: must not toggle clean_out
    noisy_in = 1;
    for (i = 0; i < 3; i = i + 1) begin
        tick;
        if (clean_out !== 1'b0) $fatal(1, "FAIL glitch %0d clean_out=%b", i, clean_out);
    end
    noisy_in = 0; tick;
    if (clean_out !== 1'b0) $fatal(1, "FAIL after glitch clean_out=%b", clean_out);

    // Mid-run reset must clear partial debounce count
    noisy_in = 1;
    tick; tick;
    rst = 1; tick; rst = 0;
    if (clean_out !== 1'b0) $fatal(1, "FAIL mid-run reset clean_out=%b", clean_out);
    for (i = 0; i < 3; i = i + 1) begin
        tick;
        if (clean_out !== 1'b0) $fatal(1, "FAIL stale count after reset step %0d", i);
    end
    tick;
    if (clean_out !== 1'b1) $fatal(1, "FAIL post-reset assert clean_out=%b", clean_out);

    $display("PASS dev-debounce-reset"); $finish;
end
endmodule
