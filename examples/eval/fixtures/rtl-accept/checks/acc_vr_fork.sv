module public_repro;
    localparam int L = 15;
    reg clk = 0, rst = 1, s_valid = 0, a_ready = 0, b_ready = 0;
    reg [7:0] s_data = 0;
    wire s_ready, a_valid, b_valid;
    wire [7:0] a_data, b_data;
    acc_vr_fork dut(.clk(clk), .rst(rst), .s_valid(s_valid), .s_ready(s_ready), .s_data(s_data),
        .a_valid(a_valid), .a_ready(a_ready), .a_data(a_data), .b_valid(b_valid), .b_ready(b_ready), .b_data(b_data));

    reg [0:L-1] svp = 15'b111011111111011;
    reg [0:L-1] arp = 15'b100011101001110;
    reg [0:L-1] brp = 15'b001010001001101;
    integer i, errors;
    reg da, db, eav, ebv, esr;

    task tick; #2 clk = 1; #1; clk = 0; #1; endtask

    initial begin
        errors = 0; da = 0; db = 0;
        tick();
        rst = 0;
        for (i = 0; i < L; i = i + 1) begin
            s_valid = svp[i]; a_ready = arp[i]; b_ready = brp[i]; s_data = i;
            #1;
            eav = s_valid & ~da; ebv = s_valid & ~db; esr = (a_ready | da) & (b_ready | db);
            if (a_valid !== eav) begin $display("cycle %0d: a_valid expected %0d, got %0d", i + 1, eav, a_valid); errors = errors + 1; end
            if (b_valid !== ebv) begin $display("cycle %0d: b_valid expected %0d, got %0d", i + 1, ebv, b_valid); errors = errors + 1; end
            if (s_ready !== esr) begin $display("cycle %0d: s_ready expected %0d, got %0d", i + 1, esr, s_ready); errors = errors + 1; end
            tick();
            if (s_valid && esr) begin da = 0; db = 0; end
            else begin
                if (eav && a_ready) da = 1;
                if (ebv && b_ready) db = 1;
            end
        end
        if (errors) $fatal(1, "%0d mismatches", errors);
        $display("PASS"); $finish;
    end
endmodule
