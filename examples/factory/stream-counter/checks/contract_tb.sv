module contract_tb;
    reg clk = 0, rst = 0, valid = 0, ready = 0;
    wire [3:0] count;
    reg [3:0] expected;
    stream_counter dut(.clk(clk), .rst(rst), .valid(valid), .ready(ready), .count(count));

    task tick(input reg reset, input reg v, input reg r);
        begin
            rst = reset; valid = v; ready = r;
            #2 clk = 1;
            if (reset) expected = 0;
            else if (v && r) expected = expected + 1'b1;
            #1;
            if (count !== expected)
                $fatal(1, "count=%h expected=%h rst=%b valid=%b ready=%b", count, expected, rst, valid, ready);
            #1 clk = 0;
        end
    endtask

    initial begin
        tick(1, 0, 1);
        repeat (17) tick(0, 1, 1);
        tick(0, 0, 1);
        tick(1, 1, 1);
        if ($test$plusargs("acceptance")) begin
            repeat (3) tick(0, 1, 0);
            tick(0, 1, 1);
            tick(0, 0, 0);
            tick(1, 1, 0);
        end
        $display("FACTORY_CONTRACT_PASS");
        $finish;
    end
endmodule
