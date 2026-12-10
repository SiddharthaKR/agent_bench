module public_repro;
    localparam int P = 3;
    localparam int N = 30;
    reg clk = 0, rst = 1, en = 0;
    wire tick;
    d2_edge_tick #(.PERIOD(P)) dut(clk, rst, en, tick);

    reg [0:N-1] ens = 30'b101111110101111111010111111111;
    integer i, errors, cnt;
    reg t;

    task clk_tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        errors = 0; cnt = 0; t = 0;
        clk_tick();
        rst = 0;
        for (i = 0; i < N; i = i + 1) begin
            en = ens[i];
            clk_tick();
            if (!en) begin t = 0; cnt = 0; end
            else if (cnt == P - 1) begin cnt = 0; t = 1; end
            else begin cnt = cnt + 1; t = 0; end
            if (tick !== t) begin
                $display("cycle %0d: tick expected %0d, got %0d (en=%0d, period=%0d)", i + 1, t, tick, en, P);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
