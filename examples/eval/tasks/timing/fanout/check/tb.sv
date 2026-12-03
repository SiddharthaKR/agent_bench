module tb;
logic clk=0; always #5 clk=~clk;
logic clr=0, en=0, hold=0; logic [127:0] din=0; logic [2047:0] dout;
shift_bank dut(.*);

int L = 0;
logic          exp_clr [1:600];
logic          exp_en  [1:600];
 logic          exp_hold [1:600];
logic [127:0]  exp_din [1:600];
logic [2047:0] model;

function automatic logic [127:0] rnd128();
    return {$urandom, $urandom, $urandom, $urandom} | 128'd1;
endfunction

initial begin
    clr = 1;
    repeat (4) @(posedge clk);
    #1 clr = 0;
    repeat (4) @(posedge clk);
    #1;
    en = 1; din = 128'hA5A5_0000_1111_2222_3333_4444_5555_6666;
    for (int k = 1; k <= 12 && L == 0; k++) begin
        @(posedge clk); #1;
        en = 0;
        if (dout[127:0] === 128'hA5A5_0000_1111_2222_3333_4444_5555_6666) L = k;
    end
    if (L == 0) $fatal(1, "FAIL pushed word never reached dout[127:0]");
    $display("LATENCY %0d", L);
    clr = 1; repeat (L + 2) @(posedge clk); #1 clr = 0;
    repeat (L + 2) @(posedge clk); #1;
    model = '0;
    for (int i = 1; i <= 500; i++) begin
        clr = (i % 83 == 0);
        en  = ($urandom_range(0, 3) != 0);
        hold = ($urandom_range(0, 3) == 0);
        din = rnd128();
        exp_clr[i] = clr; exp_en[i] = en; exp_hold[i] = hold; exp_din[i] = din;
        @(posedge clk); #1;
        if (i - L + 1 >= 1) begin
            if (exp_clr[i - L + 1]) model = '0;
            else if (exp_en[i - L + 1] && !exp_hold[i - L + 1]) model = {model[1919:0], exp_din[i - L + 1]};
            if (dout !== model) $fatal(1, "FAIL cycle %0d bank content differs", i);
        end
    end
    $display("PASS fanout");
    $finish;
end
endmodule
