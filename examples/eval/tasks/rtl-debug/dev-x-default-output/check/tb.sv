module tb;
logic [1:0] op;
logic [7:0] a, b, y;
logic err;
dev_x_default_output dut(.*);
initial begin
    // Test 2'b10 first before any branch has driven err
    op = 2'b10; a = 8'hF0; b = 8'h3C; #1;
    if (y !== 8'h30 || err !== 1'b0)
        $fatal(1, "FAIL initial AND y=%h err=%b", y, err);

    op = 2'b00; a = 8'h12; b = 8'h34; #1;
    if (y !== 8'h46 || err !== 1'b0)
        $fatal(1, "FAIL ADD y=%h err=%b", y, err);

    op = 2'b01; a = 8'h50; b = 8'h18; #1;
    if (y !== 8'h38 || err !== 1'b0)
        $fatal(1, "FAIL SUB y=%h err=%b", y, err);

    op = 2'b11; a = 8'hAA; b = 8'h55; #1;
    if (y !== 8'h00 || err !== 1'b1)
        $fatal(1, "FAIL INVALID y=%h err=%b", y, err);

    // Switch back to 2'b10 after 2'b11 to catch latched err=1
    op = 2'b10; a = 8'hA5; b = 8'h0F; #1;
    if (y !== 8'h05 || err !== 1'b0)
        $fatal(1, "FAIL post-invalid AND y=%h err=%b", y, err);

    $display("PASS dev-x-default-output"); $finish;
end
endmodule
