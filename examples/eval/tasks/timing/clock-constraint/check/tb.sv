module tb;
logic clk=0; always #5 clk=~clk;
logic rst=1, in_valid=0; logic [31:0] in_data=0;
logic out_valid; logic [31:0] crc;
crc32_word dut(.*);

int L = 0;
logic        exp_v   [1:600];
logic [31:0] exp_crc [1:600];
logic [31:0] model;

function automatic logic [31:0] step(input logic [31:0] c, input logic [31:0] d);
    logic [31:0] s;
    s = c ^ d;
    for (int i = 0; i < 32; i++) s = s[31] ? ((s << 1) ^ 32'h04C11DB7) : (s << 1);
    return s;
endfunction

initial begin
    repeat (4) @(posedge clk);
    #1 rst = 0;
    repeat (8) @(posedge clk);
    #1;
    in_valid = 1; in_data = 32'h12345678;
    for (int k = 1; k <= 12 && L == 0; k++) begin
        @(posedge clk); #1;
        in_valid = 0;
        if (out_valid === 1'b1) L = k;
    end
    if (L == 0) $fatal(1, "FAIL out_valid never asserted");
    if (crc !== step(32'hFFFFFFFF, 32'h12345678)) $fatal(1, "FAIL probe crc %h", crc);
    $display("LATENCY %0d", L);
    rst = 1; repeat (4) @(posedge clk); #1 rst = 0;
    repeat (L + 4) @(posedge clk); #1;
    model = 32'hFFFFFFFF;
    for (int i = 1; i <= 500; i++) begin
        in_valid = ($urandom_range(0, 3) != 0);
        in_data  = $urandom;
        exp_v[i] = in_valid;
        if (in_valid) model = step(model, in_data);
        exp_crc[i] = model;
        @(posedge clk); #1;
        if (i - L + 1 >= 1) begin
            if (out_valid !== exp_v[i - L + 1]) $fatal(1, "FAIL cycle %0d out_valid=%b expected %b", i, out_valid, exp_v[i - L + 1]);
            if (exp_v[i - L + 1] && crc !== exp_crc[i - L + 1]) $fatal(1, "FAIL cycle %0d crc=%h expected %h", i, crc, exp_crc[i - L + 1]);
        end
    end
    $display("PASS clock-constraint");
    $finish;
end
endmodule
