// Unseen judge: dead times 1, 3 and 5, dense random events and random resets.
module tb;
    logic clk = 0, rst = 1, evt = 0;
    logic p1, p3, p5;
    acc_edge_holdoff #(.H(1)) d1(.clk(clk), .rst(rst), .evt(evt), .pulse(p1));
    acc_edge_holdoff #(.H(3)) d3(.clk(clk), .rst(rst), .evt(evt), .pulse(p3));
    acc_edge_holdoff #(.H(5)) d5(.clk(clk), .rst(rst), .evt(evt), .pulse(p5));
    task tick; #2 clk = 1; #1; clk = 0; #1; endtask
    logic [31:0] lfsr = 32'h5eed1234;
    task step32; lfsr = {lfsr[30:0], lfsr[31] ^ lfsr[21] ^ lfsr[1] ^ lfsr[0]}; endtask

    int errors = 0, n, h1 = 0, h3 = 0, h5 = 0;
    logic e1, e3, e5;

    initial begin
        tick();
        rst = 0;
        for (n = 0; n < 8000; n++) begin
            step32();
            evt = (n < 4000) ? (lfsr[7:6] != 2'd0) : (lfsr[9:6] == 4'd0);
            step32();
            rst = (lfsr[14:9] == 6'd0);
            tick();
            e1 = 0; e3 = 0; e5 = 0;
            if (rst) begin h1 = 0; h3 = 0; h5 = 0; end
            else begin
                if (h1 > 0) h1--; else if (evt) begin e1 = 1; h1 = 1; end
                if (h3 > 0) h3--; else if (evt) begin e3 = 1; h3 = 3; end
                if (h5 > 0) h5--; else if (evt) begin e5 = 1; h5 = 5; end
            end
            if (p1 !== e1 || p3 !== e3 || p5 !== e5) begin
                if (errors < 8) $display("FAIL cycle %0d: pulse H=1/3/5 expected %0d%0d%0d, got %0d%0d%0d", n + 1, e1, e3, e5, p1, p3, p5);
                errors++;
            end
        end
        if (errors) $fatal(1, "FAIL %0d mismatches", errors);
        $display("PASS acc-edge-holdoff"); $finish;
    end
endmodule
