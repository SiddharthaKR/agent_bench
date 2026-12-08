module worker_tb;
    reg clk = 0, rst = 0, valid = 0, ready = 0;
    wire [3:0] count;
    reg [3:0] expected = 0;
    reg [2:0] vector;
    integer file, cycle = 0;
    stream_counter dut(clk, rst, valid, ready, count);

    initial begin
        file = $fopen("worker-vectors.txt", "r");
        if (!file) $fatal(1, "Could not read worker vectors");
        while ($fscanf(file, "%b", vector) == 1) begin
            {rst, valid, ready} = vector;
            #2 clk = 1;
            if (rst) expected = 0;
            else if (valid && ready) expected = expected + 1'b1;
            #1;
            if (count !== expected)
                $fatal(1, "cycle=%0d count=%h expected=%h rst=%b valid=%b ready=%b",
                       cycle, count, expected, rst, valid, ready);
            #1 clk = 0;
            cycle = cycle + 1;
        end
        $fclose(file);
        if (cycle == 0) $fatal(1, "No worker vectors ran");
        $display("FACTORY_WORKER_PASS");
        $finish;
    end
endmodule
