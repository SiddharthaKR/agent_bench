module public_repro;
    localparam int N = 10;
    reg clk = 0, rst = 1;
    wire [1:0] light;
    d2_fsm_traffic dut(clk, rst, light);

    integer i, errors, t;
    reg [1:0] elight;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        errors = 0;
        tick();
        rst = 0;
        // Defaults: red for 3 cycles, green for 4, yellow for 2. The light is red on the cycle after reset.
        for (i = 1; i <= N; i = i + 1) begin
            tick();
            t = i % 9;
            elight = t < 3 ? 2'd0 : t < 7 ? 2'd1 : 2'd2;
            if (light !== elight) begin
                $display("cycle %0d: light expected %0d, got %0d (0=red, 1=green, 2=yellow)", i, elight, light);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
