module tb;
    reg clk = 0, rst = 0, valid = 0, ready = 0;
    wire [3:0] count;
    reg [3:0] expected = 0;
    stream_counter dut (clk, rst, valid, ready, count);

    task tick(input [2:0] inputs);
        begin
            {rst, valid, ready} = inputs;
            #3 clk = 1;
            if (rst) expected = 0;
            else if (valid && ready) expected = expected + 1'b1;
            #2;
            if (count !== expected) $fatal(1, "inputs=%b actual=%d expected=%d", inputs, count, expected);
            #1 clk = 0;
        end
    endtask

    initial begin
        for (integer offset = 0; offset < 16; offset++) begin
            for (integer inputs = 0; inputs < 8; inputs++) begin
                tick(3'b100);
                repeat (offset) tick(3'b011);
                tick(inputs[2:0]);
            end
        end
        $display("PASS");
        $finish;
    end
endmodule
