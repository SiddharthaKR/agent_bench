module public_repro;
    localparam int N = 20;
    reg clk = 0, rst = 1, load = 0, en = 0;
    reg [3:0] d = 0;
    wire [3:0] q;
    wire full;
    d2_reset_load dut(clk, rst, load, en, d, q, full);

    reg [0:N-1] rsts  = 20'b00000100010001001000;
    reg [0:N-1] loads = 20'b01000100010000001000;
    reg [0:N-1] ens   = 20'b11111111111111111111;
    integer i, errors;
    reg [3:0] qm, dm;
    reg fm;

    task tick;
        #2 clk = 1; #1; clk = 0; #1;
    endtask

    initial begin
        errors = 0; qm = 0; fm = 0;
        tick();
        rst = 0;
        for (i = 0; i < N; i = i + 1) begin
            rst = rsts[i]; load = loads[i]; en = ens[i];
            if (i == 4) en = 1'b0;
            d = (i * 5 + 3) & 4'hf;
            tick();
            if (rst) begin qm = 0; fm = 0; end
            else if (load) qm = d;
            else begin
                if (fm == 0 && qm == 4'd15) fm = 1;
                if (en) qm = qm + 1;
            end
            if (q !== qm) begin
                $display("cycle %0d: q expected %0d, got %0d (rst=%0d, load=%0d, d=%0d)", i + 1, qm, q, rst, load, d);
                errors = errors + 1;
            end
            if (full !== fm) begin
                $display("cycle %0d: full expected %0d, got %0d", i + 1, fm, full);
                errors = errors + 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
