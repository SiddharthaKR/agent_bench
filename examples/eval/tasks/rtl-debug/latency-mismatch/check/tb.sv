module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1, in_valid=0;
logic [7:0] in_data=0, out_data;
logic out_valid;
latency_mismatch dut(.*);
task tick; @(posedge clk); #1; endtask
initial begin
    tick; rst=0;
    if(out_valid !== 1'b0) $fatal(1,"FAIL reset out_valid=%b",out_valid);

    // Cycle 1: in_data = 8'h10 -> expected out_data = ((8'h10 + 1) ^ 8'h5A) + 3 = 8'h4E
    in_valid=1; in_data=8'h10; tick;
    if(out_valid !== 1'b0) $fatal(1,"FAIL stage 1 premature out_valid=%b",out_valid);

    // Cycle 2: in_data = 8'h20 -> expected out_data = ((8'h20 + 1) ^ 8'h5A) + 3 = 8'h7E
    in_valid=1; in_data=8'h20; tick;
    if(out_valid !== 1'b0) $fatal(1,"FAIL stage 2 premature out_valid=%b",out_valid);

    // Cycle 3: idle; first result must appear now
    in_valid=0; in_data=8'hFF; tick;
    if(out_valid !== 1'b1 || out_data !== 8'h4E)
        $fatal(1,"FAIL cycle 3 out_valid=%b out_data=%h",out_valid,out_data);

    // Cycle 4: second result must appear now
    tick;
    if(out_valid !== 1'b1 || out_data !== 8'h7E)
        $fatal(1,"FAIL cycle 4 out_valid=%b out_data=%h",out_valid,out_data);

    // Cycle 5: idle must propagate
    tick;
    if(out_valid !== 1'b0) $fatal(1,"FAIL cycle 5 out_valid=%b",out_valid);

    $display("PASS latency-mismatch"); $finish;
end
endmodule
